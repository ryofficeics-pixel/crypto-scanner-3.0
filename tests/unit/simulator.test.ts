import { describe, expect, it } from "vitest";
import {
  completedCandlesAt, DEFAULT_SIMULATION_CONFIG, planIsValid, simulateLongTrade, simulatePortfolio, simulateTrade,
  type SignalPlan, type SimulationConfig,
} from "@/research/backtest/simulator";
import { candle } from "../helpers";

const context = { riskMode: "NEUTRAL", btcTrend1h: "range", btcTrend4h: "range", btcVolatility: "normal", reason: "test" } as const;
const plan: SignalPlan = { symbol: "TESTUSDT", signalIndex: 0, signalTime: 1, entryType: "LIMIT", entry: 95, stopLoss: 90, target: 105, setupType: "TREND_PULLBACK", regime: "trending", tier: "A", qualityScore: 70, marketContext: context };
const frictionless: SimulationConfig = { ...DEFAULT_SIMULATION_CONFIG, entryFeeRate: 0, exitFeeRate: 0, slippageRate: 0 };
const bar = (index: number, open: number, high: number, low: number, close: number) => ({ ...candle(index, close, high, low), open });

describe("backtest execution", () => {
  it("keeps a limit order unfilled when no future candle touches entry", () => {
    const candles = [candle(0, 100), candle(1, 101, 102, 99), candle(2, 100, 101, 96)];
    expect(simulateLongTrade(plan, candles, { ...DEFAULT_SIMULATION_CONFIG, entryExpiryBars: 2 }).outcome).toBe("UNFILLED");
  });

  it("uses STOP_FIRST when one bar touches both stop and target and flags the collision", () => {
    const candles = [candle(0, 100), candle(1, 100, 106, 89)];
    const trade = simulateLongTrade({ ...plan, entryType: "MARKET", entry: 100 }, candles);
    expect(trade.outcome).toBe("FILLED_LOSS");
    expect(trade.collision).toBe(true);
  });

  it("reports AMBIGUOUS when configured instead of assuming an intrabar order", () => {
    const candles = [candle(0, 100), candle(1, 100, 106, 89)];
    expect(simulateLongTrade({ ...plan, entryType: "MARKET", entry: 100 }, candles, { ...DEFAULT_SIMULATION_CONFIG, collisionRule: "AMBIGUOUS" }).outcome).toBe("AMBIGUOUS");
  });

  it("excludes candles that close after the historical decision time", () => {
    const candles = [candle(0, 100), candle(1, 101), candle(2, 500)];
    const cutoff = candles[1].closeTime;
    expect(completedCandlesAt(candles, cutoff).map((item) => item.close)).toEqual([100, 101]);
  });

  it("exits a long at the gapped open, not at the stop price", () => {
    const candles = [candle(0, 100), bar(1, 100, 101, 99, 100), bar(2, 80, 81, 79, 80)];
    const trade = simulateTrade({ ...plan, entryType: "MARKET", entry: 100, stopLoss: 95, target: 110 }, candles, frictionless);
    expect(trade.outcome).toBe("FILLED_LOSS");
    expect(trade.gapThrough).toBe(true);
    expect(trade.exitPrice).toBe(80);
    expect(trade.grossReturnPct).toBeCloseTo(-20, 10);
  });

  it("exits a short at the gapped open above its stop", () => {
    const candles = [candle(0, 100), bar(1, 100, 101, 99, 100), bar(2, 120, 121, 119, 120)];
    const trade = simulateTrade({ ...plan, entryType: "MARKET", entry: 100, stopLoss: 105, target: 90, direction: "SHORT", marketType: "USDT_PERPETUAL" }, candles, frictionless);
    expect(trade.outcome).toBe("FILLED_LOSS");
    expect(trade.gapThrough).toBe(true);
    expect(trade.grossReturnPct).toBeCloseTo(-20, 10);
  });

  it("wins a short when price falls to target", () => {
    const candles = [candle(0, 100), bar(1, 100, 101, 99, 100), bar(2, 99, 99.5, 89, 90)];
    const trade = simulateTrade({ ...plan, entryType: "MARKET", entry: 100, stopLoss: 105, target: 90, direction: "SHORT", marketType: "USDT_PERPETUAL" }, candles, frictionless);
    expect(trade.outcome).toBe("FILLED_WIN");
    expect(trade.grossReturnPct).toBeCloseTo(10, 10);
    expect(trade.rMultiple).toBeCloseTo(2, 10);
  });

  it("charges fees and slippage per hand calculation", () => {
    // Long MARKET fill at 100, target 110. Slippage 0.1%, fees 0.1% per side.
    const config = { ...DEFAULT_SIMULATION_CONFIG, entryFeeRate: 0.001, exitFeeRate: 0.001, slippageRate: 0.001 };
    const candles = [candle(0, 100), bar(1, 100, 111, 99.5, 110)];
    const trade = simulateTrade({ ...plan, entryType: "MARKET", entry: 100, stopLoss: 95, target: 110 }, candles, config);
    const entryExec = 100.1;
    const exitExec = 110 * 0.999;
    const expected = (exitExec - entryExec) / entryExec - 0.001 - 0.001 * exitExec / entryExec;
    expect(trade.netReturnPct).toBeCloseTo(expected * 100, 10);
    expect(trade.grossReturnPct).toBeCloseTo(10, 10);
  });

  it("applies funding only for settlements between fill and exit, signed by direction", () => {
    const candles = [candle(0, 100), bar(1, 100, 101, 99, 100), bar(2, 100, 101, 99, 100), bar(3, 100, 111, 99, 110)];
    const funding = [
      { time: candles[0].closeTime, rate: 0.01 }, // before fill: ignored
      { time: candles[2].openTime, rate: 0.001 },
      { time: candles[3].openTime, rate: 0.002 },
    ];
    const longPerp = simulateTrade({ ...plan, entryType: "MARKET", entry: 100, stopLoss: 95, target: 110, marketType: "USDT_PERPETUAL" }, candles, frictionless, funding);
    expect(longPerp.fundingPct).toBeCloseTo(-0.3, 10);
    expect(longPerp.netReturnPct).toBeCloseTo(10 - 0.3, 10);
    const spot = simulateTrade({ ...plan, entryType: "MARKET", entry: 100, stopLoss: 95, target: 110 }, candles, frictionless, funding);
    expect(spot.fundingPct).toBe(0);
  });

  it("rejects spot shorts and wrong-side plans", () => {
    expect(planIsValid({ ...plan, direction: "SHORT", entry: 100, stopLoss: 105, target: 90 })).toBe(false);
    expect(planIsValid({ ...plan, direction: "SHORT", marketType: "USDT_PERPETUAL", entry: 100, stopLoss: 95, target: 90 })).toBe(false);
    expect(planIsValid({ ...plan, entry: Number.NaN })).toBe(false);
    expect(simulateTrade({ ...plan, direction: "SHORT", entryType: "MARKET" }, [candle(0, 100), candle(1, 100)]).outcome).toBe("UNFILLED");
  });

  it("invalidates a limit order when a bar opens beyond the stop before fill", () => {
    const candles = [candle(0, 100), bar(1, 89, 89.5, 88, 89)];
    expect(simulateTrade(plan, candles).outcome).toBe("INVALIDATED_BEFORE_FILL");
  });
});

describe("portfolio", () => {
  const base = simulateTrade({ ...plan, entryType: "MARKET", entry: 100, stopLoss: 90, target: 110 }, [candle(0, 100), bar(1, 100, 111, 99, 110)], frictionless);

  it("sizes from stop distance and settles equity", () => {
    // risk 1% of 10_000 = 100; stop distance 10% -> notional 1_000; +10% -> +100.
    const result = simulatePortfolio([base], { initialEquity: 10_000, riskPerTrade: 0.01, maxConcurrentPositions: 2 });
    expect(result.finalEquity).toBeCloseTo(10_100, 8);
    expect(result.turnover).toBeCloseTo(0.2, 8);
  });

  it("rejects a second simultaneous position on the same instrument", () => {
    const result = simulatePortfolio([base, { ...base, signalTime: 2 }], { initialEquity: 10_000, riskPerTrade: 0.01, maxConcurrentPositions: 5 });
    expect(result.acceptedTrades).toHaveLength(1);
    expect(result.skippedForDuplicate).toBe(1);
  });

  it("caps notional at the configured fraction and never exceeds free equity", () => {
    const tight = { ...base, stopLoss: 99.9 };
    const result = simulatePortfolio([tight], { initialEquity: 10_000, riskPerTrade: 0.01, maxConcurrentPositions: 1, maxNotionalFraction: 0.5 });
    expect(result.turnover).toBeCloseTo(1, 8);
  });
});
