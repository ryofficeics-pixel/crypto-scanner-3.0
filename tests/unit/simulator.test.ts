import { describe, expect, it } from "vitest";
import { completedCandlesAt, DEFAULT_SIMULATION_CONFIG, simulateLongTrade, type SignalPlan } from "@/research/backtest/simulator";
import { candle } from "../helpers";

const context = { riskMode: "NEUTRAL", btcTrend1h: "range", btcTrend4h: "range", btcVolatility: "normal", reason: "test" } as const;
const plan: SignalPlan = { symbol: "TESTUSDT", signalIndex: 0, signalTime: 1, entryType: "LIMIT", entry: 95, stopLoss: 90, target: 105, setupType: "TREND_PULLBACK", regime: "trending", tier: "A", qualityScore: 70, marketContext: context };

describe("backtest execution", () => {
  it("keeps a limit order unfilled when no future candle touches entry", () => {
    const candles = [candle(0, 100), candle(1, 101, 102, 99), candle(2, 100, 101, 96)];
    expect(simulateLongTrade(plan, candles, { ...DEFAULT_SIMULATION_CONFIG, entryExpiryBars: 2 }).outcome).toBe("UNFILLED");
  });

  it("uses STOP_FIRST when one bar touches both stop and target", () => {
    const candles = [candle(0, 100), candle(1, 100, 106, 89)];
    expect(simulateLongTrade({ ...plan, entryType: "MARKET", entry: 100 }, candles).outcome).toBe("FILLED_LOSS");
  });

  it("excludes candles that close after the historical decision time", () => {
    const candles = [candle(0, 100), candle(1, 101), candle(2, 500)];
    const cutoff = candles[1].closeTime;
    expect(completedCandlesAt(candles, cutoff).map((item) => item.close)).toEqual([100, 101]);
  });
});
