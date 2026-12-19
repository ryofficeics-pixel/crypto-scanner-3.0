import { describe, expect, it } from "vitest";
import { bootstrapMeanCI, computeMetrics, dailyReturns, median } from "@/research/backtest/metrics";
import type { PortfolioResult, SimulatedTrade } from "@/research/backtest/simulator";

function trade(net: number, risk = 5, outcome: SimulatedTrade["outcome"] = net > 0 ? "FILLED_WIN" : "FILLED_LOSS", t = 0): SimulatedTrade {
  return {
    symbol: "T", signalIndex: 0, signalTime: t, entryType: "MARKET", entry: 100, stopLoss: 100 - risk, target: 110, setupType: "TREND_PULLBACK",
    regime: "trending", tier: "A", qualityScore: 70, marketContext: { riskMode: "NEUTRAL", btcTrend1h: "range", btcTrend4h: "range", btcVolatility: "normal", reason: "" },
    direction: "LONG", marketType: "SPOT", outcome, fillIndex: 1, exitIndex: 2, fillTime: t + 1, exitTime: t + 3_600_000, fillPrice: 100, exitPrice: 100,
    grossReturnPct: net + 0.2, netReturnPct: net, feesPct: 0.2, slippagePct: 0, fundingPct: 0, rMultiple: net / risk, gapThrough: false, collision: false,
    barsHeld: 2, fillLatencyBars: 1,
  };
}

const portfolio: PortfolioResult = { initialEquity: 100, finalEquity: 110, maxDrawdownPct: 5, equityCurve: [{ time: 0, equity: 100 }], acceptedTrades: [], skippedForCapacity: 0, skippedForDuplicate: 0, skippedForDrawdown: 0, turnover: 1 };

describe("metrics hand calculations", () => {
  it("computes expectancy, profit factor, R and rates", () => {
    const trades = [trade(10), trade(-5), trade(4), trade(-2)];
    const m = computeMetrics(trades, portfolio);
    expect(m.expectancyNetPct).toBeCloseTo(1.75, 12);
    expect(m.profitFactor).toBeCloseTo(14 / 7, 12);
    expect(m.winRate).toBe(0.5);
    expect(m.expectancyNetR).toBeCloseTo(0.35, 12);
    expect(m.totalReturnPct).toBeCloseTo(10, 12);
    expect(m.recoveryFactor).toBeCloseTo(2, 12);
    expect(m.feesContributionPct).toBeCloseTo(-0.8, 12);
    expect(m.sampleSizeWarning).toContain("4 filled");
    // mean 0.0175, sample sd of [0.1,-0.05,0.04,-0.02]
    const values = [0.1, -0.05, 0.04, -0.02];
    const sd = Math.sqrt(values.reduce((s, v) => s + (v - 0.0175) ** 2, 0) / 3);
    expect(m.perTradeSharpe).toBeCloseTo(0.0175 / sd, 10);
    expect(m.tStatistic).toBeCloseTo(0.0175 / sd * 2, 10);
  });

  it("handles zero trades without NaN", () => {
    const m = computeMetrics([], { ...portfolio, finalEquity: 100, maxDrawdownPct: 0 });
    expect(Object.values(m).filter((value) => typeof value === "number").every(Number.isFinite)).toBe(true);
    expect(m.profitFactor).toBe(0);
  });

  it("uses the true median for even sample sizes", () => {
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([3, 1, 2])).toBe(2);
  });

  it("produces deterministic bootstrap intervals", () => {
    const values = Array.from({ length: 50 }, (_, i) => (i % 5) - 2);
    expect(bootstrapMeanCI(values)).toEqual(bootstrapMeanCI(values));
    const ci = bootstrapMeanCI(values)!;
    expect(ci.low).toBeLessThan(0);
    expect(ci.high).toBeGreaterThan(0);
    expect(bootstrapMeanCI([1, 2, 3])).toBeNull();
  });

  it("carries equity forward on days without exits", () => {
    const day = 86_400_000;
    const curve = [{ time: 0, equity: 100 }, { time: day * 1.5, equity: 110 }];
    const returns = dailyReturns(curve, 0, day * 3);
    expect(returns[0]).toBe(0);
    expect(returns[1]).toBeCloseTo(0.1, 12);
    expect(returns.slice(2).every((value) => value === 0)).toBe(true);
  });
});
