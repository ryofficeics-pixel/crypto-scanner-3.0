import { describe, expect, it } from "vitest";
import { endIndex, fundingAt, windowAt, type Dataset } from "@/research/backtest/data";
import { generateDecisions, runBacktest, type RunnerConfig } from "@/research/backtest/runner";
import type { Candle } from "@/lib/market/types";

const HOUR = 3_600_000;
function series(intervalMs: number, count: number, start: number, seed: number): Candle[] {
  const out: Candle[] = [];
  let previous = 100 + seed;
  for (let i = 0; i < count; i++) {
    const close = (100 + seed) * (1 + 0.00002 * i * (intervalMs / HOUR) + Math.sin((i * intervalMs) / HOUR / (8 + seed)) * 0.03);
    const openTime = start + i * intervalMs;
    out.push({ openTime, open: previous, high: Math.max(previous, close) * 1.004, low: Math.min(previous, close) * 0.996, close, volume: 1000 + ((i * 7) % 13) * 50, closeTime: openTime + intervalMs - 1 });
    previous = close;
  }
  return out;
}

function dataset(days: number, marketType: Dataset["marketType"] = "SPOT"): Dataset {
  const start = Date.UTC(2025, 0, 1);
  const end = start + days * 86_400_000 - 1;
  const map: Dataset["series"] = new Map();
  ["BTCUSDT", "AAAUSDT", "BBBUSDT"].forEach((symbol, seed) => {
    map.set(symbol, {
      symbol, instrument: null,
      m15: series(900_000, days * 96, start, seed), h1: series(HOUR, days * 24, start, seed), h4: series(4 * HOUR, days * 6, start, seed),
      funding: Array.from({ length: days * 3 }, (_, i) => ({ time: start + i * 8 * HOUR, rate: 0.0001 })),
    });
  });
  return { marketType, exchange: "TEST", start, end, series: map };
}

const config: RunnerConfig = {
  stepHours: 24, warmupDays: 45, deepScanCount: 20, seed: "t", ablations: [], splits: { train: 0.6, validation: 0.8 }, folds: 2,
  portfolio: { initialEquity: 10_000, riskPerTrade: 0.01, maxConcurrentPositions: 3 },
};

describe("point-in-time research helpers", () => {
  const candles = series(HOUR, 10, 0, 0);
  it("only returns candles closed at or before the decision", () => {
    expect(endIndex(candles, candles[3].closeTime)).toBe(3);
    expect(endIndex(candles, candles[3].closeTime - 1)).toBe(2);
    expect(windowAt(candles, candles[5].closeTime, 3).map((c) => c.openTime)).toEqual([candles[3].openTime, candles[4].openTime, candles[5].openTime]);
    expect(fundingAt([{ time: 10, rate: 1 }, { time: 20, rate: 2 }], 15)).toEqual({ time: 10, rate: 1 });
  });
});

describe("runner", () => {
  it("produces identical decisions when future data is altered (no lookahead)", () => {
    const base = dataset(70);
    // Gate needs >=100 days of BTC daily history; this test checks lookahead only.
    const noGate: RunnerConfig = { ...config, rules: { btcRegimeGate: false } };
    const decisionsBase = generateDecisions(base, noGate);
    const cutoff = base.start + 60 * 86_400_000;
    const altered = dataset(70);
    for (const item of altered.series.values()) {
      for (const key of ["m15", "h1", "h4"] as const) {
        item[key] = item[key].map((candle) => (candle.openTime > cutoff ? { ...candle, close: candle.close * 3, high: candle.high * 3, open: candle.open * 3, low: candle.low * 3 } : candle));
      }
    }
    const decisionsAltered = generateDecisions(altered, noGate);
    const before = (list: typeof decisionsBase) => list.filter((d) => d.time < cutoff).map((d) => `${d.time}|${d.symbol}|${d.result.setup.type}|${d.result.entry}`);
    expect(before(decisionsBase).length).toBeGreaterThan(0);
    expect(before(decisionsAltered)).toEqual(before(decisionsBase));
  });

  it("is deterministic and reports splits, folds, stress and baselines", () => {
    const a = runBacktest(dataset(80), config);
    const b = runBacktest(dataset(80), config);
    expect(a.production.metrics).toEqual(b.production.metrics);
    expect(Object.keys(a.production.bySplit)).toEqual(["TRAIN", "VALIDATION", "TEST_HOLDOUT"]);
    expect(a.production.folds).toHaveLength(2);
    expect(Object.keys(a.stress)).toEqual(["doubleCosts", "delayedFillTwoBars", "ambiguousCollisions"]);
    expect(a.baselines).toHaveProperty("emaTrend");
    expect(a.notes.join(" ")).toMatch(/survivorship/);
  });

  it("never opens spot shorts but allows perpetual shorts in the EMA baseline", () => {
    const spot = runBacktest(dataset(80), config);
    expect(spot.trades.every((trade) => trade.direction === "LONG")).toBe(true);
    const perp = runBacktest(dataset(80, "USDT_PERPETUAL"), config);
    expect(perp.trades.every((trade) => trade.marketType === "USDT_PERPETUAL")).toBe(true);
  });
});
