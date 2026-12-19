import type { Candle } from "../market/types";

/** Wilder ATR series; index i covers candles[0..i]. Entries before warmup are null. */
export function atrSeries(candles: Candle[], period = 14): Array<number | null> {
  const out: Array<number | null> = candles.map(() => null);
  if (candles.length <= period) return out;
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += trueRange(candles[i], candles[i - 1]);
  let atr = sum / period;
  out[period] = atr;
  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + trueRange(candles[i], candles[i - 1])) / period;
    out[i] = atr;
  }
  return out;
}

export function trueRange(candle: Candle, previous: Candle): number {
  return Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close));
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export type LiquidityTier = "HIGH" | "MEDIUM" | "LOW" | "THIN";

export interface VolatilityProfile {
  /** ATR(14, 1h) / close, percent. */
  natrPct: number | null;
  /** Annualized realized volatility from 1h log returns (last 72 completed bars), percent. */
  realizedVolPct: number | null;
  /** Last completed 1h range / median 1h range over 50 bars. */
  rangeExpansion: number | null;
  /** Last completed 15m volume / mean of previous 20 bars. */
  relativeVolume: number | null;
  /** Mean 15m trade count over last 20 bars, when the provider supplies trades. */
  averageTrades15m: number | null;
  /** Spread from top-of-book bid/ask when available; null means not measured. */
  spreadPct: number | null;
  /** Tier from 24h quote volume. This is NOT order-book depth. */
  liquidityTier: LiquidityTier;
  abnormalVolume: boolean;
  wickAnomaly: boolean;
  /** ATR(14,1h) five bars ago below 0.75x its 100-bar median. */
  compressed: boolean;
  /** Last completed 1h bar range > 1.8x prior ATR and close above the prior 20-bar high. */
  bullishExpansion: boolean;
}

export function liquidityTier(quoteVolume24h: number): LiquidityTier {
  if (quoteVolume24h >= 100_000_000) return "HIGH";
  if (quoteVolume24h >= 10_000_000) return "MEDIUM";
  if (quoteVolume24h >= 1_000_000) return "LOW";
  return "THIN";
}

export function volatilityProfile(
  m15: Candle[],
  h1: Candle[],
  quoteVolume24h: number,
  book: { bid: number | null; ask: number | null } = { bid: null, ask: null }
): VolatilityProfile {
  const atr = atrSeries(h1);
  const lastAtr = atr.at(-1) ?? null;
  const close = h1.at(-1)?.close ?? null;
  const natrPct = lastAtr !== null && close ? lastAtr / close * 100 : null;

  const recent = h1.slice(-73);
  const logReturns = recent.slice(1).map((candle, index) => Math.log(candle.close / recent[index].close));
  let realizedVolPct: number | null = null;
  if (logReturns.length >= 24) {
    const mean = logReturns.reduce((sum, value) => sum + value, 0) / logReturns.length;
    const variance = logReturns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (logReturns.length - 1);
    realizedVolPct = Math.sqrt(variance) * Math.sqrt(24 * 365) * 100;
  }

  const ranges = h1.slice(-51, -1).map((candle) => candle.high - candle.low);
  const medianRange = median(ranges);
  const lastBar = h1.at(-1);
  const rangeExpansion = lastBar && medianRange && medianRange > 0 ? (lastBar.high - lastBar.low) / medianRange : null;

  const prior15 = m15.slice(-21, -1);
  const avgVolume = prior15.length >= 10 ? prior15.reduce((sum, candle) => sum + candle.volume, 0) / prior15.length : null;
  const lastVolume = m15.at(-1)?.volume ?? null;
  const relativeVolume = avgVolume && avgVolume > 0 && lastVolume !== null ? lastVolume / avgVolume : null;
  const withTrades = m15.slice(-20).filter((candle) => candle.trades !== undefined);
  const averageTrades15m = withTrades.length >= 10 ? withTrades.reduce((sum, candle) => sum + (candle.trades ?? 0), 0) / withTrades.length : null;
  const spreadPct = book.bid !== null && book.ask !== null && book.ask >= book.bid && book.bid > 0
    ? (book.ask - book.bid) / ((book.ask + book.bid) / 2) * 100
    : null;

  let wickAnomaly = false;
  const priorAtr = atr.at(-2) ?? null;
  if (lastBar && priorAtr) {
    const upper = lastBar.high - Math.max(lastBar.open, lastBar.close);
    const lower = Math.min(lastBar.open, lastBar.close) - lastBar.low;
    wickAnomaly = Math.max(upper, lower) > priorAtr * 3;
  }

  const definedAtr = atr.slice(-105, -5).filter((value): value is number => value !== null);
  const atrMedian = median(definedAtr);
  const atrFiveAgo = atr.at(-6) ?? null;
  const compressed = definedAtr.length >= 50 && atrMedian !== null && atrFiveAgo !== null && atrFiveAgo < atrMedian * 0.75;
  const priorHigh = h1.length > 21 ? Math.max(...h1.slice(-21, -1).map((candle) => candle.high)) : null;
  const bullishExpansion = !!lastBar && priorAtr !== null && priorHigh !== null
    && lastBar.high - lastBar.low > priorAtr * 1.8 && lastBar.close > priorHigh;

  return {
    natrPct,
    realizedVolPct,
    rangeExpansion,
    relativeVolume,
    averageTrades15m,
    spreadPct,
    liquidityTier: liquidityTier(quoteVolume24h),
    abnormalVolume: relativeVolume !== null && relativeVolume >= 5,
    wickAnomaly,
    compressed,
    bullishExpansion,
  };
}
