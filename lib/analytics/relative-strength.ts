import type { Candle } from "../market/types";

export interface ReturnWindows {
  /** Percent returns over completed candles: 1h = 4x15m, 4h = 4x1h, 24h = 24x1h, 7d = 42x4h. */
  h1: number | null;
  h4: number | null;
  h24: number | null;
  d7: number | null;
}

export interface RelativeStrength {
  returns: ReturnWindows;
  benchmark: string | null;
  /** Asset return minus benchmark return per window (percentage points). Null when windows are not aligned. */
  vsBenchmark: ReturnWindows | null;
  /** Fraction of the last 24 completed 1h closes above the 1h close 24 bars earlier. */
  trendPersistence: number | null;
  /** Percent drawdown of the last close from the highest high of the last 7 days (4h candles). */
  drawdownFrom7dHighPct: number | null;
  /** True when asset and benchmark last completed candles share the same close time on every timeframe. */
  aligned: boolean;
}

export function windowReturn(candles: Candle[], bars: number): number | null {
  if (candles.length <= bars) return null;
  const last = candles.at(-1)!.close;
  const previous = candles.at(-1 - bars)!.close;
  return previous > 0 ? (last / previous - 1) * 100 : null;
}

export function returnWindows(candles: { m15: Candle[]; h1: Candle[]; h4: Candle[] }): ReturnWindows {
  return {
    h1: windowReturn(candles.m15, 4),
    h4: windowReturn(candles.h1, 4),
    h24: windowReturn(candles.h1, 24),
    d7: windowReturn(candles.h4, 42),
  };
}

function sameClose(a: Candle[], b: Candle[]): boolean {
  return a.length > 0 && b.length > 0 && a.at(-1)!.closeTime === b.at(-1)!.closeTime;
}

export function relativeStrength(
  asset: { m15: Candle[]; h1: Candle[]; h4: Candle[] },
  benchmark: { symbol: string; m15: Candle[]; h1: Candle[]; h4: Candle[] } | null
): RelativeStrength {
  const returns = returnWindows(asset);
  const aligned = !!benchmark && sameClose(asset.m15, benchmark.m15) && sameClose(asset.h1, benchmark.h1) && sameClose(asset.h4, benchmark.h4);
  let vsBenchmark: ReturnWindows | null = null;
  if (benchmark && aligned) {
    const bench = returnWindows(benchmark);
    const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
    vsBenchmark = { h1: diff(returns.h1, bench.h1), h4: diff(returns.h4, bench.h4), h24: diff(returns.h24, bench.h24), d7: diff(returns.d7, bench.d7) };
  }
  const h1 = asset.h1;
  let trendPersistence: number | null = null;
  if (h1.length >= 48) {
    const reference = h1.at(-25)!.close;
    trendPersistence = h1.slice(-24).filter((candle) => candle.close > reference).length / 24;
  }
  const week = asset.h4.slice(-42);
  const high = week.length ? Math.max(...week.map((candle) => candle.high)) : null;
  const drawdownFrom7dHighPct = high && week.length ? (week.at(-1)!.close / high - 1) * 100 : null;
  return { returns, benchmark: benchmark?.symbol ?? null, vsBenchmark, trendPersistence, drawdownFrom7dHighPct, aligned };
}
