// lib/indicators.ts
// RSI, EMA, MACD, Bollinger Bands, Stoch RSI, ATR, Heikin-Ashi trend, OBV divergence and rolling VWAP distance.
//
// The oscillator/average kernel below reproduces `technicalindicators@3.1.0` bit for bit, including its RSI rounding
// to 2 decimals and its warm-up, without generators or linked lists (RUST-DECISION.md). Operation order
// matters: reordering floating-point sums changes results. tests/unit/indicator-parity.test.ts checks every field
// against the library. Inputs are validated candles (finite, prices > 0).

import type { Candle } from "./binance";

export type HaTrend = "bullish" | "bearish" | "transitioning" | null;
export type ObvDivergence = "bullish" | "bearish" | null;

export interface IndicatorSnapshot {
  rsi: number | null;
  rsiPrev: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  ema20Prev: number | null;
  ema50Prev: number | null;
  macdHist: number | null;
  macdHistPrev: number | null;
  macdHistPrev2: number | null; // two bars ago, for acceleration slope
  macdLine: number | null;
  macdSignal: number | null;
  bbUpper: number | null;
  bbLower: number | null;
  bbMiddle: number | null;
  stochRsiK: number | null;
  stochRsiKPrev: number | null;
  stochRsiD: number | null;
  atr: number | null;
  volume: number;
  volumeAvg20: number | null;
  close: number;
  haTrend: HaTrend;
  obvDivergence: ObvDivergence;
  vwapDist: number | null; // % distance from VWAP (positive = above)
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Heikin-Ashi candle trend detector.
 * Requires candles.length >= lookback + 2
 */
function computeHaTrend(candles: Candle[], lookback = 3): HaTrend {
  if (candles.length < lookback + 2) return null;

  const slice = candles.slice(-(lookback + 2));
  interface HaCandle { open: number; close: number; high: number; low: number; }
  const ha: HaCandle[] = [];
  let prevHaOpen  = (slice[0].open + slice[0].close) / 2;
  let prevHaClose = (slice[0].open + slice[0].high + slice[0].low + slice[0].close) / 4;

  for (let i = 1; i < slice.length; i++) {
    const c       = slice[i];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const haOpen  = (prevHaOpen + prevHaClose) / 2;
    const haHigh  = Math.max(c.high, haOpen, haClose);
    const haLow   = Math.min(c.low,  haOpen, haClose);
    ha.push({ open: haOpen, close: haClose, high: haHigh, low: haLow });
    prevHaOpen  = haOpen;
    prevHaClose = haClose;
  }

  const recent     = ha.slice(-lookback);
  const allGreen   = recent.every((c) => c.close > c.open);
  const allRed     = recent.every((c) => c.close < c.open);
  const noLowerWick = recent.every((c) => Math.min(c.open, c.close) - c.low  < 1e-10 * Math.abs(c.close));
  const noUpperWick = recent.every((c) => c.high - Math.max(c.open, c.close)  < 1e-10 * Math.abs(c.close));

  if (allGreen && noLowerWick) return "bullish";
  if (allRed   && noUpperWick) return "bearish";

  const cur  = recent[recent.length - 1];
  const prev = recent[recent.length - 2];
  if (cur && prev) {
    const curGreen  = cur.close  > cur.open;
    const prevGreen = prev.close > prev.open;
    if (curGreen !== prevGreen) return "transitioning";
  }
  return allGreen ? "bullish" : allRed ? "bearish" : null;
}

/**
 * OBV (On-Balance Volume) divergence detector.
 *
 * Computes OBV series, then compares price trend vs OBV trend over
 * the last `lookback` candles using linear regression slope:
 *   Bullish divergence: price making lower lows but OBV making higher lows
 *   Bearish divergence: price making higher highs but OBV making lower highs
 *
 * Reference: standard OBV formula from Freqtrade/TA-Lib
 *   OBV[i] = OBV[i-1] + volume[i]  if close[i] > close[i-1]
 *           = OBV[i-1] - volume[i]  if close[i] < close[i-1]
 *           = OBV[i-1]              if close[i] = close[i-1]
 */
function computeObvDivergence(candles: Candle[], lookback = 20): ObvDivergence {
  if (candles.length < lookback + 2) return null;

  const slice = candles.slice(-(lookback + 1));

  // Compute OBV
  const obv: number[] = [0];
  for (let i = 1; i < slice.length; i++) {
    const prev = obv[obv.length - 1];
    if      (slice[i].close > slice[i - 1].close) obv.push(prev + slice[i].volume);
    else if (slice[i].close < slice[i - 1].close) obv.push(prev - slice[i].volume);
    else                                            obv.push(prev);
  }

  // Linear regression slope helper
  const slope = (arr: number[]): number => {
    const n     = arr.length;
    const xMean = (n - 1) / 2;
    const yMean = arr.reduce((s, v) => s + v, 0) / n;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
      num += (i - xMean) * (arr[i] - yMean);
      den += (i - xMean) ** 2;
    }
    return den === 0 ? 0 : num / den;
  };

  const prices  = slice.slice(1).map((c) => c.close); // same length as obv tail
  const obvTail = obv.slice(1);

  const priceSlope = slope(prices);
  const obvSlope   = slope(obvTail);

  // Normalize slopes by their mean to make comparison scale-independent
  const priceMean = prices.reduce((a, b) => a + b, 0) / prices.length;
  const obvMean   = Math.abs(obvTail.reduce((a, b) => a + b, 0) / obvTail.length) || 1;

  const priceNorm = priceSlope / priceMean;
  const obvNorm   = obvSlope   / obvMean;

  const THRESHOLD = 0.0002; // minimum slope magnitude to avoid noise

  // Bullish divergence: price falling, OBV rising (smart money accumulating)
  if (priceNorm < -THRESHOLD && obvNorm > THRESHOLD) return "bullish";
  // Bearish divergence: price rising, OBV falling (smart money distributing)
  if (priceNorm > THRESHOLD && obvNorm < -THRESHOLD) return "bearish";

  return null;
}

/**
 * VWAP approximation over the last N candles.
 *
 * True intraday VWAP resets at session open. Since we don't have
 * tick data, we approximate using OHLC/4 as typical price over
 * the last `period` candles, which is the standard "rolling VWAP"
 * approach used in freqtrade community strategies.
 *
 * Returns % distance of current close from VWAP.
 * Positive = price above VWAP (bullish bias)
 * Negative = price below VWAP (potential support / buy zone)
 */
function computeVwapDist(candles: Candle[], period = 20): number | null {
  if (candles.length < period) return null;

  const slice = candles.slice(-period);
  let cumTPV = 0; // cumulative (typical price × volume)
  let cumVol = 0;

  for (const c of slice) {
    const tp = (c.high + c.low + c.close) / 3; // typical price
    cumTPV += tp * c.volume;
    cumVol += c.volume;
  }

  if (cumVol === 0) return null;
  const vwap   = cumTPV / cumVol;
  const close  = candles[candles.length - 1].close;
  return ((close - vwap) / vwap) * 100;
}

/** Same value as `parseFloat(x.toFixed(2))` for x in [0, 100]; falls back to it near exact halves. */
function round2(x: number): number {
  const scaled = x * 100;
  const floor = Math.floor(scaled);
  return Math.abs(scaled - floor - 0.5) < 1e-6 ? parseFloat(x.toFixed(2)) : Math.round(scaled) / 100;
}

/** EMA seeded with the SMA of the first `period` values. Entry 0 is the value at index period - 1. */
export function emaSeries(values: number[], period: number): number[] {
  const out: number[] = [];
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  const exponent = 2 / (period + 1);
  // Library quirk: a seed of exactly 0 is advanced once more with the same value (reachable only via the MACD signal line).
  if (ema === 0) ema = values[period - 1] * exponent;
  out.push(ema);
  for (let i = period; i < values.length; i++) {
    ema = (values[i] - ema) * exponent + ema;
    out.push(ema);
  }
  return out;
}

/** Wilder RSI rounded to 2 decimals. Entry 0 is the value at index `period`. */
function rsiSeries(values: number[], period: number): number[] {
  const out: number[] = [];
  let gain = 0, loss = 0;
  for (let i = 1; i < values.length; i++) {
    const up = values[i] - values[i - 1];
    const down = values[i - 1] - values[i];
    if (i <= period) {
      if (up > 0) gain += up;
      if (down > 0) loss += down;
      if (i < period) continue;
      gain /= period;
      loss /= period;
    } else {
      gain = (gain * (period - 1) + (up > 0 ? up : 0)) / period;
      loss = (loss * (period - 1) + (down > 0 ? down : 0)) / period;
    }
    out.push(loss === 0 ? 100 : gain === 0 ? 0 : round2(100 - 100 / (1 + gain / loss)));
  }
  return out;
}

/** Rolling SMA with a running sum. Entry 0 is the value at index period - 1. */
function smaSeries(values: number[], period: number): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    if (i >= period) sum = sum - values[i - period] + values[i]; else sum += values[i];
    if (i >= period - 1) out.push(sum / period);
  }
  return out;
}

/** %K of the RSI within its own `period` window; K and D are 3-bar SMAs of it (see computeIndicators). */
function stochasticOfRsi(rsi: number[], period: number): number[] {
  const out: number[] = [];
  let high = 0, low = Infinity;
  for (let i = 0; i < rsi.length; i++) {
    if (i >= period) {
      const start = i - period + 1;
      // Library quirk kept: a rescan stops at an RSI of exactly 0.
      if (rsi[i - period] === high) {
        if (rsi[start]) high = rsi[start];
        for (let j = start + 1; j <= i && rsi[j]; j++) if (high <= rsi[j]) high = rsi[j];
      }
      if (rsi[i - period] === low) {
        if (rsi[start]) low = rsi[start];
        for (let j = start + 1; j <= i && rsi[j]; j++) if (low >= rsi[j]) low = rsi[j];
      }
    }
    if (high <= rsi[i]) high = rsi[i];
    if (low >= rsi[i]) low = rsi[i];
    if (i < period - 1) continue;
    const k = (rsi[i] - low) / (high - low) * 100;
    out.push(Number.isNaN(k) ? 0 : k);
  }
  return out;
}

/** Last Wilder ATR(period), or null before warm-up. */
export function lastAtr(candles: Candle[], period = 14): number | null {
  if (candles.length <= period) return null;
  const range = (i: number) => {
    const { high, low } = candles[i];
    const previous = candles[i - 1].close;
    return Math.max(high - low, Math.abs(high - previous), Math.abs(low - previous));
  };
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += range(i);
  let atr = sum / period;
  const exponent = 1 / period;
  for (let i = period + 1; i < candles.length; i++) atr = (range(i) - atr) * exponent + atr;
  return finiteOrNull(atr);
}

export function computeIndicators(candles: Candle[]): IndicatorSnapshot {
  const closes  = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);

  const rsi    = rsiSeries(closes, 14);
  const ema20  = emaSeries(closes, 20);
  const ema50  = emaSeries(closes, 50);
  const ema200 = emaSeries(closes, 200);

  const slow       = emaSeries(closes, 26);
  const fast       = emaSeries(closes, 12).slice(26 - 12);
  const macdLine   = slow.map((value, i) => fast[i] - value);
  const signal     = emaSeries(macdLine, 9);
  const macdHist   = signal.map((value, i) => macdLine[i + 8] - value);

  const bbMiddle = smaSeries(closes, 20).at(-1);
  let bbWidth: number | null = null;
  if (bbMiddle !== undefined) {
    let squares = 0;
    for (let i = closes.length - 20; i < closes.length; i++) squares += (closes[i] - bbMiddle) ** 2;
    bbWidth = Math.sqrt(squares / 20) * 2;
  }

  const stochK = smaSeries(stochasticOfRsi(rsi, 14), 3);
  const stochD = smaSeries(stochK, 3);
  const volumeAvg20 = volumes.length >= 20
    ? volumes.slice(-20).reduce((a, b) => a + b, 0) / 20
    : null;

  return {
    rsi:           finiteOrNull(rsi.at(-1)),
    rsiPrev:       finiteOrNull(rsi.at(-2)),
    ema20:         finiteOrNull(ema20.at(-1)),
    ema50:         finiteOrNull(ema50.at(-1)),
    ema200:        finiteOrNull(ema200.at(-1)),
    ema20Prev:     finiteOrNull(ema20.at(-2)),
    ema50Prev:     finiteOrNull(ema50.at(-2)),
    macdHist:      finiteOrNull(macdHist.at(-1)),
    macdHistPrev:  finiteOrNull(macdHist.at(-2)),
    macdHistPrev2: finiteOrNull(macdHist.at(-3)),
    macdLine:      finiteOrNull(macdLine.at(-1)),
    macdSignal:    finiteOrNull(signal.at(-1) || null), // the library reports a signal of exactly 0 as undefined
    bbUpper:       bbWidth === null ? null : finiteOrNull(bbMiddle! + bbWidth),
    bbLower:       bbWidth === null ? null : finiteOrNull(bbMiddle! - bbWidth),
    bbMiddle:      finiteOrNull(bbMiddle),
    // K and D are published together, once D has warmed up.
    stochRsiK:     stochD.length >= 1 ? finiteOrNull(stochK.at(-1)) : null,
    stochRsiKPrev: stochD.length >= 2 ? finiteOrNull(stochK.at(-2)) : null,
    stochRsiD:     finiteOrNull(stochD.at(-1)),
    atr:           lastAtr(candles),
    volume:        Number.isFinite(volumes.at(-1)) ? volumes.at(-1)! : 0,
    volumeAvg20:   finiteOrNull(volumeAvg20),
    close:         Number.isFinite(closes.at(-1)) ? closes.at(-1)! : 0,
    haTrend:       computeHaTrend(candles),
    obvDivergence: computeObvDivergence(candles),
    vwapDist:      computeVwapDist(candles),
  };
}
