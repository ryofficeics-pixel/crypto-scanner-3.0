import { describe, expect, it } from "vitest";
import { backtest, buildPanel, summarize, targetWeights, SPOT_COSTS, type DailyBar, type StrategyParams } from "@/lib/strategies/extreme";
import { computeExtremeSignal, EXTREME_PARAMS, EXTREME_PERP_PARAMS, parseDailyRow } from "@/lib/strategies/extreme-live";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);
function bars(closes: number[], symbolVolume = 1e9): DailyBar[] {
  return closes.map((close, i) => ({ openTime: T0 + i * DAY, open: i ? closes[i - 1] : close, high: Math.max(close, i ? closes[i - 1] : close) * 1.01, low: Math.min(close, i ? closes[i - 1] : close) * 0.99, close, quoteVolume: symbolVolume }));
}
const up = Array.from({ length: 150 }, (_, i) => 100 + i);
const down = Array.from({ length: 150 }, (_, i) => 250 - i);

describe("extreme strategy engine", () => {
  it("BTC trend: long above SMA100, cash (spot) or short (perp) below", () => {
    const upPanel = buildPanel({ BTCUSDT: bars(up) });
    const downPanel = buildPanel({ BTCUSDT: bars(down) });
    const d = 149;
    expect(targetWeights(upPanel, d, EXTREME_PARAMS, 0).get(0)).toBe(1);
    expect(targetWeights(downPanel, d, EXTREME_PARAMS, 0).get(0)).toBeUndefined();
    expect(targetWeights(downPanel, d, EXTREME_PERP_PARAMS, 0).get(0)).toBe(-1);
  });

  it("decisions use only data up to the decision close (no lookahead)", () => {
    const series = [...up.slice(0, 120), ...Array.from({ length: 30 }, () => 10)];
    const full = buildPanel({ BTCUSDT: bars(series) });
    const truncated = buildPanel({ BTCUSDT: bars(series.slice(0, 120)) });
    for (let d = 100; d < 120; d++) expect(targetWeights(full, d, EXTREME_PARAMS, 0).get(0)).toBe(targetWeights(truncated, d, EXTREME_PARAMS, 0).get(0));
  });

  it("charges costs on turnover and executes at the next open", () => {
    const panel = buildPanel({ BTCUSDT: bars(up) });
    const hold: StrategyParams = { ...EXTREME_PARAMS, family: "BTC_HOLD" };
    const result = backtest(panel, hold, SPOT_COSTS, T0 + 110 * DAY, T0 + 140 * DAY);
    // First day: entry cost 0.15% plus open-to-open return.
    // Decide at close of day 110, hold open(111) -> open(112); in this fixture open[i] = close[i-1].
    const firstReturn = up[111] / up[110] - 1;
    expect(result.dailyReturns[0]).toBeCloseTo(firstReturn - SPOT_COSTS.tradeCost, 10);
    expect(summarize(result).totalReturn).toBeGreaterThan(0);
  });

  it("exits a delisted holding at its last close and never fabricates prices", () => {
    const live = bars(Array.from({ length: 200 }, (_, i) => 100 + i), 2e9);
    const dying = bars(Array.from({ length: 150 }, (_, i) => 100 + i * 2), 3e9);
    const panel = buildPanel({ BTCUSDT: live, DEADUSDT: dying });
    const params: StrategyParams = { family: "XSMOM", universeSize: 5, minHistory: 60, lookback: 30, skip: 0, holdings: 1, rebalanceDays: 1, absoluteFilter: false, btcFilter: 0, inverseVol: false, longShort: false };
    const result = backtest(panel, params, SPOT_COSTS, T0 + 100 * DAY, T0 + 190 * DAY);
    expect(result.dailyReturns.every(Number.isFinite)).toBe(true);
    expect(result.equity.at(-1)!).toBeGreaterThan(0);
  });
});

describe("extreme live signal", () => {
  it("parses Binance daily rows and rejects malformed ones", () => {
    expect(parseDailyRow([T0, "1", "2", "0.5", "1.5", "10", T0 + DAY - 1, "15"])).toMatchObject({ open: 1, close: 1.5, quoteVolume: 15 });
    expect(parseDailyRow([T0, "1", "0.9", "0.5", "1.5", "10", T0 + DAY - 1, "15"])).toBeNull();
  });

  it("reports state, since-date and next decision from completed candles only", () => {
    const now = T0 + 150 * DAY + 3_600_000;
    const signal = computeExtremeSignal([...bars(up), { openTime: T0 + 150 * DAY, open: 1, high: 1, low: 1, close: 1, quoteVolume: 1 }], now);
    expect(signal.spot.state).toBe("LONG");
    expect(signal.btcClose).toBe(249);
    expect(signal.asOf).toBe(new Date(T0 + 150 * DAY).toISOString());
    expect(signal.nextDecision).toBe(new Date(T0 + 151 * DAY).toISOString());
    expect(computeExtremeSignal(bars(down), T0 + 150 * DAY).perp.state).toBe("SHORT");
  });

  it("fails closed on stale, gapped or short history", () => {
    expect(() => computeExtremeSignal(bars(up), T0 + 160 * DAY)).toThrow(/stale/);
    const gapped = bars(up).filter((_, i) => i !== 120);
    expect(() => computeExtremeSignal(gapped, T0 + 150 * DAY)).toThrow(/gap/);
    expect(() => computeExtremeSignal(bars(up.slice(0, 50)), T0 + 50 * DAY)).toThrow(/Not enough/);
  });
});

describe("extreme holdings", () => {
  it("applies the same rule per holding and fails closed per holding", async () => {
    const now = T0 + 150 * DAY + 3_600_000;
    const { computeTrendState, getHoldingTrends, parseGateDailyRow } = await import("@/lib/strategies/extreme-live");
    expect(computeTrendState("XUSDT", bars(down), now).spot.state).toBe("CASH");
    expect(computeTrendState("XUSDT", bars(down), now).perp.state).toBe("SHORT");
    expect(() => computeTrendState("XUSDT", bars(down.slice(0, 50)), T0 + 50 * DAY)).toThrow(/Not enough/);
    expect(parseGateDailyRow([String(T0 / 1000), "10", "2", "3", "1", "1.5", "5", "false"])).toBeNull();
    expect(parseGateDailyRow([String(T0 / 1000), "10", "2", "3", "1", "1.5", "5", "true"])?.close).toBe(2);
    const gateRows = bars(up).map((bar) => [String(bar.openTime / 1000), String(bar.quoteVolume), String(bar.close), String(bar.high), String(bar.low), String(bar.open), "1", "true"]);
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("binance")) return new Response(JSON.stringify({ code: -1121, msg: "Invalid symbol." }), { status: 400 });
      if (url.includes("STALE_USDT")) return new Response(JSON.stringify(gateRows.slice(0, 120)), { status: 200 });
      return new Response(JSON.stringify(gateRows), { status: 200 });
    }) as typeof fetch;
    const [ok, stale] = await getHoldingTrends(["GOODUSDT", "STALEUSDT"], fetcher, now);
    expect(ok.ok && ok.venue === "GATE" && ok.spot.state === "LONG").toBe(true);
    expect(ok.ok && ok.history?.tradeCost).toBe(0.0025);
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error).toMatch(/stale/);
  });
});
