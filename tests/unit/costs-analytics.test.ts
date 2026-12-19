import { describe, expect, it } from "vitest";
import { buildCostModel, netRiskReward } from "@/lib/signals/costs";
import { buildDerivativesContext } from "@/lib/signals/derivatives";
import { classifyMarketRegime, computeBreadth, universeBreadth } from "@/lib/analytics/breadth";
import { relativeStrength, windowReturn } from "@/lib/analytics/relative-strength";
import { atrSeries, liquidityTier, volatilityProfile } from "@/lib/analytics/volatility";
import { toFundingSignal } from "@/lib/scan/run-scan";
import { buildGateUniverse } from "@/lib/market/futures/gate-usdt";
import { gateContracts, gateTickers } from "../fixtures/futures-payloads";
import { candle, makeCandles, scaleCandles } from "../helpers";

describe("cost model", () => {
  it("charges spot fees and slippage on both sides", () => {
    const costs = buildCostModel({ marketType: "SPOT", side: "LONG" });
    expect(costs.roundTripCostPct).toBeCloseTo(0.3, 12);
    expect(costs.estimatedFundingCostPct).toBeNull();
  });
  it("signs funding by direction and never credits received funding", () => {
    const long = buildCostModel({ marketType: "USDT_PERPETUAL", side: "LONG", takerFeeRate: 0.0005, fundingRate: 0.0001, fundingIntervalHours: 8 });
    const short = buildCostModel({ marketType: "USDT_PERPETUAL", side: "SHORT", takerFeeRate: 0.0005, fundingRate: 0.0001, fundingIntervalHours: 8 });
    expect(long.estimatedFundingCostPct).toBeCloseTo(0.03, 12);
    expect(short.estimatedFundingCostPct).toBeCloseTo(-0.03, 12);
    expect(long.roundTripCostPct).toBeCloseTo(0.2 + 0.03, 12);
    expect(short.roundTripCostPct).toBeCloseTo(0.2, 12);
  });
  it("computes net reward/risk by hand", () => {
    const costs = buildCostModel({ marketType: "SPOT", side: "LONG" });
    // risk 2%, reward 4%, costs 0.3% -> (4-0.3)/(2+0.3)
    expect(netRiskReward(100, 98, 104, costs)).toBeCloseTo(3.7 / 2.3, 12);
  });
  it("normalizes funding to percent per 8h", () => {
    expect(toFundingSignal("X", 0.0005, 4)).toMatchObject({ fundingRate: 0.1, signal: "moderate" });
    expect(toFundingSignal("X", 0.002, 8)).toMatchObject({ signal: "extreme_long" });
    expect(toFundingSignal("X", null, 8)).toBeUndefined();
  });
});

describe("derivatives context", () => {
  const ticker = buildGateUniverse(gateContracts, gateTickers).tickers[0];
  it("computes basis and OI change only on aligned hourly windows", () => {
    const hour = 3_600_000;
    const oi = Array.from({ length: 25 }, (_, i) => ({ time: i * hour, openInterestValue: 100 + i }));
    const context = buildDerivativesContext(ticker, oi, 47000, 2);
    expect(context.oiChange24hPct).toBeCloseTo((124 / 100 - 1) * 100, 10);
    expect(context.markIndexBasisPct).toBeCloseTo((47091.28 / 47110.09 - 1) * 100, 10);
    expect(context.interpretation.join(" ")).toMatch(/not observable/);
    const gapped = oi.map((point, i) => (i === 0 ? { ...point, time: -10 * hour } : point));
    expect(buildDerivativesContext(ticker, gapped, null, null).oiChange24hPct).toBeNull();
  });
  it("reports missing inputs instead of inventing them", () => {
    const context = buildDerivativesContext({ ...ticker, fundingRate: null, markPrice: null }, null, null, null);
    expect(context.missing).toEqual(expect.arrayContaining(["funding rate", "open interest"]));
    expect(context.oiChange24hPct).toBeNull();
  });
});

describe("analytics", () => {
  it("is scale invariant for volatility and relative strength", () => {
    const base = makeCandles(250);
    const scaled = scaleCandles(base, 1000);
    const a = volatilityProfile(base, base, 2e6);
    const b = volatilityProfile(scaled, scaled, 2e6);
    expect(b.natrPct).toBeCloseTo(a.natrPct!, 8);
    expect(b.realizedVolPct).toBeCloseTo(a.realizedVolPct!, 8);
    expect(relativeStrength({ m15: scaled, h1: scaled, h4: scaled }, null).returns.h24).toBeCloseTo(relativeStrength({ m15: base, h1: base, h4: base }, null).returns.h24!, 8);
  });
  it("computes window returns and refuses misaligned benchmarks", () => {
    const candles = [candle(0, 100), candle(1, 110)];
    expect(windowReturn(candles, 1)).toBeCloseTo(10, 12);
    expect(windowReturn(candles, 2)).toBeNull();
    const asset = makeCandles(100);
    const bench = makeCandles(99);
    const rs = relativeStrength({ m15: asset, h1: asset, h4: asset }, { symbol: "BTCUSDT", m15: bench, h1: bench, h4: bench });
    expect(rs.aligned).toBe(false);
    expect(rs.vsBenchmark).toBeNull();
  });
  it("warms up ATR with nulls and labels liquidity tiers from volume only", () => {
    const atr = atrSeries(makeCandles(20));
    expect(atr.slice(0, 14).every((value) => value === null)).toBe(true);
    expect(atr[14]).not.toBeNull();
    expect(liquidityTier(5e5)).toBe("THIN");
    expect(liquidityTier(2e8)).toBe("HIGH");
    expect(volatilityProfile(makeCandles(50), makeCandles(50), 1e6).spreadPct).toBeNull();
  });
  it("classifies breadth regimes from documented thresholds and allows UNKNOWN", () => {
    const universe = universeBreadth(Array.from({ length: 40 }, (_, i) => (i < 30 ? 2 : -1)));
    expect(universe.advancers).toBe(30);
    const sample = { sampleSize: 20, pctAboveEma20: 80, pctAboveEma50: 75, pctAboveEma200: 70, medianVolumeExpansion: 1.1, medianRelativeStrength24h: 1 };
    expect(classifyMarketRegime(universe, sample, { trend4h: "up", volatility: "normal" }).regime).toBe("BULLISH_TREND");
    expect(classifyMarketRegime(universe, sample, null).regime).toBe("UNKNOWN");
    expect(computeBreadth([], [], null).regime).toBe("UNKNOWN");
  });
});
