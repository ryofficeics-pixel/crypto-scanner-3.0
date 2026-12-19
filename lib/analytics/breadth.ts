import { EMA } from "technicalindicators";
import type { Candle } from "../market/types";

export type MarketRegimeLabel =
  | "BULLISH_TREND"
  | "BEARISH_TREND"
  | "RANGE"
  | "HIGH_VOLATILITY_EXPANSION"
  | "LOW_VOLATILITY_COMPRESSION"
  | "MIXED"
  | "UNKNOWN";

export interface UniverseBreadth {
  /** Eligible tickers (after quote/stablecoin/leveraged filters) in the 24h overview. */
  universeCount: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  median24hChangePct: number | null;
  /** Cross-sectional standard deviation of 24h % change. */
  dispersion24hPct: number | null;
}

export interface SampleBreadth {
  /** Number of deep-scanned instruments with enough 4h history. Biased: candidates are pre-selected. */
  sampleSize: number;
  pctAboveEma20: number | null;
  pctAboveEma50: number | null;
  pctAboveEma200: number | null;
  /** Median ratio of last-24h volume to prior-24h volume on 1h candles. */
  medianVolumeExpansion: number | null;
  /** Median 24h return minus BTC 24h return (percentage points), aligned candles only. */
  medianRelativeStrength24h: number | null;
}

export interface BreadthSnapshot {
  universe: UniverseBreadth;
  sample: SampleBreadth;
  regime: MarketRegimeLabel;
  regimeReason: string;
  method: string;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function universeBreadth(changes: number[]): UniverseBreadth {
  const finite = changes.filter(Number.isFinite);
  const mean = finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : 0;
  return {
    universeCount: finite.length,
    advancers: finite.filter((value) => value > 0).length,
    decliners: finite.filter((value) => value < 0).length,
    unchanged: finite.filter((value) => value === 0).length,
    median24hChangePct: median(finite),
    dispersion24hPct: finite.length > 1 ? Math.sqrt(finite.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (finite.length - 1)) : null,
  };
}

function aboveEma(candles: Candle[], period: number): boolean | null {
  if (candles.length < period) return null;
  const series = EMA.calculate({ period, values: candles.map((candle) => candle.close) });
  const ema = series.at(-1);
  return ema === undefined || !Number.isFinite(ema) ? null : candles.at(-1)!.close > ema;
}

function pct(values: Array<boolean | null>): number | null {
  const defined = values.filter((value): value is boolean => value !== null);
  return defined.length >= 5 ? defined.filter(Boolean).length / defined.length * 100 : null;
}

export function sampleBreadth(samples: Array<{ h1: Candle[]; h4: Candle[] }>, btc: { h1: Candle[] } | null): SampleBreadth {
  const volumeExpansion: number[] = [];
  const rs: number[] = [];
  const btcReturn = btc && btc.h1.length > 24 ? btc.h1.at(-1)!.close / btc.h1.at(-25)!.close - 1 : null;
  for (const sample of samples) {
    const h1 = sample.h1;
    if (h1.length >= 48) {
      const last = h1.slice(-24).reduce((sum, candle) => sum + candle.volume, 0);
      const prior = h1.slice(-48, -24).reduce((sum, candle) => sum + candle.volume, 0);
      if (prior > 0) volumeExpansion.push(last / prior);
    }
    if (btcReturn !== null && btc && h1.length > 24 && h1.at(-1)!.closeTime === btc.h1.at(-1)!.closeTime) {
      rs.push((h1.at(-1)!.close / h1.at(-25)!.close - 1 - btcReturn) * 100);
    }
  }
  return {
    sampleSize: samples.length,
    pctAboveEma20: pct(samples.map((sample) => aboveEma(sample.h4, 20))),
    pctAboveEma50: pct(samples.map((sample) => aboveEma(sample.h4, 50))),
    pctAboveEma200: pct(samples.map((sample) => aboveEma(sample.h4, 200))),
    medianVolumeExpansion: median(volumeExpansion),
    medianRelativeStrength24h: median(rs),
  };
}

/**
 * Rule-based market regime. Thresholds are documented in docs/architecture/SIGNAL_METHODOLOGY.md.
 * Inputs are point-in-time (completed candles and the current 24h overview).
 */
export function classifyMarketRegime(
  universe: UniverseBreadth,
  sample: SampleBreadth,
  btc: { trend4h: "up" | "down" | "range"; volatility: "low" | "normal" | "high" } | null
): { regime: MarketRegimeLabel; reason: string } {
  if (!btc || sample.pctAboveEma50 === null || universe.universeCount < 20) {
    return { regime: "UNKNOWN", reason: "insufficient breadth sample or BTC context unavailable" };
  }
  const advanceShare = universe.advancers / Math.max(1, universe.advancers + universe.decliners) * 100;
  const above50 = sample.pctAboveEma50;
  if (btc.volatility === "high" && (universe.dispersion24hPct ?? 0) >= 8) {
    return { regime: "HIGH_VOLATILITY_EXPANSION", reason: `BTC volatility high, 24h dispersion ${(universe.dispersion24hPct ?? 0).toFixed(1)}pp` };
  }
  if (btc.trend4h === "up" && above50 >= 60 && advanceShare >= 55) {
    return { regime: "BULLISH_TREND", reason: `BTC 4h up, ${above50.toFixed(0)}% of sample above 4h EMA50, ${advanceShare.toFixed(0)}% advancers` };
  }
  if (btc.trend4h === "down" && above50 <= 40 && advanceShare <= 45) {
    return { regime: "BEARISH_TREND", reason: `BTC 4h down, ${above50.toFixed(0)}% of sample above 4h EMA50, ${advanceShare.toFixed(0)}% advancers` };
  }
  if (btc.volatility === "low") {
    return { regime: "LOW_VOLATILITY_COMPRESSION", reason: "BTC volatility low relative to its recent range" };
  }
  if (btc.trend4h === "range" && above50 > 40 && above50 < 60) {
    return { regime: "RANGE", reason: `BTC 4h range, ${above50.toFixed(0)}% of sample above 4h EMA50` };
  }
  return { regime: "MIXED", reason: `BTC 4h ${btc.trend4h}, ${above50.toFixed(0)}% above EMA50, ${advanceShare.toFixed(0)}% advancers` };
}

export function computeBreadth(
  changes: number[],
  samples: Array<{ h1: Candle[]; h4: Candle[] }>,
  btc: { h1: Candle[]; trend4h: "up" | "down" | "range"; volatility: "low" | "normal" | "high" } | null
): BreadthSnapshot {
  const universe = universeBreadth(changes);
  const sample = sampleBreadth(samples, btc);
  const { regime, reason } = classifyMarketRegime(universe, sample, btc);
  return {
    universe,
    sample,
    regime,
    regimeReason: reason,
    method: "Advancers/decliners and dispersion use the full eligible 24h ticker universe. EMA breadth and relative strength use the deep-scan sample, which is pre-selected by liquidity and movement and is therefore biased.",
  };
}
