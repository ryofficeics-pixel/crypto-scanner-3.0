/**
 * "Novel" rule set tested in research/strategies/novel.ts with fixed, pre-registered parameters.
 * Pure functions shared by research and production. Decisions use data up to the close of day d only.
 */
import { mean, runLength, targetWeights, universeAt, volatility, type Panel, type StrategyParams, type WeightFn } from "./extreme";

export const NOVEL_PARAMS = {
  volTarget: { lookback: 100, targetVol: 0.4, volWindow: 30, rebalanceBand: 0.1 },
  correlation: { size: 20, window: 30, riskOff: 0.85, riskOn: 0.6 },
  weekend: { threshold: 0.04 },
  carry: { enter: 0.0009, exit: 0, maxWeight: 0.25 },
  squeeze: { drop: -0.1, oiRise: 0.15, maxHoldDays: 14, maxWeight: 0.25 },
} as const;

/** BTC trend (close > SMA100) with exposure min(1, targetVol / realised 30d vol). 0 when below trend or history is short. */
export function volScaledTrendWeight(close: Float64Array, d: number, p = NOVEL_PARAMS.volTarget): number {
  const need = Math.max(p.lookback, p.volWindow + 1);
  if (runLength(close, d, need) < need) return 0;
  if (!(close[d] > mean(close, d - p.lookback + 1, d))) return 0;
  const annualVol = volatility(close, d, p.volWindow) * Math.sqrt(365);
  return Math.min(1, p.targetVol / annualVol);
}

export function volScaledTrendFn(btcIndex: number, p = NOVEL_PARAMS.volTarget): WeightFn {
  return (panel, d, current) => {
    const target = volScaledTrendWeight(panel.close[btcIndex], d, p);
    const held = current.get(btcIndex) ?? 0;
    // Trade only on state change or when exposure drifts beyond the band (limits turnover).
    if ((target === 0) === (held === 0) && Math.abs(target - held) < p.rebalanceBand) return current;
    return target > 0 ? new Map([[btcIndex, target]]) : new Map();
  };
}

function correlation(a: Float64Array, b: Float64Array, d: number, window: number): number {
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0;
  for (let i = d - window + 1; i <= d; i++) {
    const x = Math.log(a[i] / a[i - 1]);
    const y = Math.log(b[i] / b[i - 1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return NaN;
    sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y; n++;
  }
  const cov = sab / n - (sa / n) * (sb / n);
  const va = saa / n - (sa / n) ** 2;
  const vb = sbb / n - (sb / n) ** 2;
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : NaN;
}

/** Average 30d correlation of the top-20 liquid alts (point-in-time) to BTC. NaN if not computable. */
export function altBtcCorrelation(panel: Panel, d: number, btcIndex: number, p = NOVEL_PARAMS.correlation): number {
  if (runLength(panel.close[btcIndex], d, p.window + 1) < p.window + 1) return NaN;
  const alts = universeAt(panel, d, p.size + 1, p.window + 2).filter((member) => member.index !== btcIndex).slice(0, p.size);
  const values = alts.map((member) => correlation(panel.close[member.index], panel.close[btcIndex], d, p.window)).filter(Number.isFinite);
  return values.length >= p.size / 2 ? values.reduce((sum, value) => sum + value, 0) / values.length : NaN;
}

/** Hysteresis regime: risk-off above 0.85 until correlation falls below 0.6. Unknown correlation = risk-off (fail closed). */
export function correlationRegime(panel: Panel, btcIndex: number, p = NOVEL_PARAMS.correlation): { corr: Float64Array; allowed: Uint8Array } {
  const n = panel.dates.length;
  const corr = new Float64Array(n).fill(NaN);
  const allowed = new Uint8Array(n);
  let state = false;
  for (let d = 0; d < n; d++) {
    corr[d] = altBtcCorrelation(panel, d, btcIndex, p);
    if (!Number.isFinite(corr[d])) state = false;
    else if (state && corr[d] > p.riskOff) state = false;
    else if (!state && corr[d] < (Number.isFinite(corr[d - 1]) ? p.riskOn : p.riskOff)) state = true;
    allowed[d] = state ? 1 : 0;
  }
  return { corr, allowed };
}

export const ALT_MOMENTUM: StrategyParams = { family: "XSMOM", universeSize: 20, minHistory: 60, lookback: 30, skip: 0, holdings: 5, rebalanceDays: 7, absoluteFilter: false, btcFilter: 0, inverseVol: false, longShort: false };

export function correlationGateFn(allowed: Uint8Array, btcIndex: number): WeightFn {
  return (panel, d) => (allowed[d] ? targetWeights(panel, d, ALT_MOMENTUM, btcIndex) : new Map());
}

/** Top-20 alts: hold each alt above its SMA100; its slot rotates into BTC when BTC is above SMA100; else cash. */
export function rotateToBtcFn(btcIndex: number, size = 20, lookback = 100, rotate = true): WeightFn {
  return (panel, d) => {
    const weights = new Map<number, number>();
    const alts = universeAt(panel, d, size + 1, lookback + 1).filter((member) => member.index !== btcIndex).slice(0, size);
    if (alts.length === 0) return weights;
    const btc = panel.close[btcIndex];
    const btcUp = runLength(btc, d, lookback) >= lookback && btc[d] > mean(btc, d - lookback + 1, d);
    const slot = 1 / size;
    for (const member of alts) {
      const c = panel.close[member.index];
      if (c[d] > mean(c, d - lookback + 1, d)) weights.set(member.index, (weights.get(member.index) ?? 0) + slot);
      else if (rotate && btcUp) weights.set(btcIndex, (weights.get(btcIndex) ?? 0) + slot);
    }
    return weights;
  };
}

/** Weekend fade: decided at Sunday close; Friday->Sunday move beyond ±4% on below-average weekend volume. +1 long, -1 short, 0 none. */
export function weekendFadeSignal(panel: Panel, index: number, d: number, p = NOVEL_PARAMS.weekend): number {
  if (new Date(panel.dates[d]).getUTCDay() !== 0) return 0;
  const c = panel.close[index];
  const v = panel.quoteVolume[index];
  if (runLength(c, d, 33) < 33) return 0;
  const move = c[d] / c[d - 2] - 1;
  const weekendVolume = (v[d] + v[d - 1]) / 2;
  if (!(weekendVolume < mean(v, d - 31, d - 2))) return 0;
  if (move > p.threshold) return -1;
  if (move < -p.threshold) return 1;
  return 0;
}

export function weekendFadeFn(index: number, longShort: boolean): WeightFn {
  return (panel, d) => {
    const signal = weekendFadeSignal(panel, index, d);
    if (signal > 0 || (signal < 0 && longShort)) return new Map([[index, signal]]);
    return new Map();
  };
}

/** Funding carry state for one perp: enter when the day's funding sum >= 0.09% (avg 0.03%/8h), exit when it turns negative. */
export function carryState(dailyFunding: number, wasOn: boolean, p = NOVEL_PARAMS.carry): boolean {
  if (!Number.isFinite(dailyFunding)) return false;
  return wasOn ? dailyFunding >= p.exit : dailyFunding >= p.enter;
}

/** Short-squeeze setup at close d: 3-day drop <= -10%, open interest +15% over 3 days, negative funding. */
export function squeezeSetup(close: ArrayLike<number>, oi: ArrayLike<number>, funding: ArrayLike<number>, d: number, p = NOVEL_PARAMS.squeeze): boolean {
  if (d < 3) return false;
  const ret = close[d] / close[d - 3] - 1;
  const oiChange = oi[d] / oi[d - 3] - 1;
  return Number.isFinite(ret) && Number.isFinite(oiChange) && Number.isFinite(funding[d]) && ret <= p.drop && oiChange >= p.oiRise && funding[d] < 0;
}

export const LISTING_PARAMS = { volumeMultiple: 5, minMedianQuoteVolume: 20_000, minHistory: 60, holdDays: 30, slots: 10, tradeCost: 0.005 } as const;

/** Gate-only volume spike at close d: volume >= 5x the prior 30-day median (median >= $20k), green day, >= 60 days history. */
export function listingSetup(open: ArrayLike<number>, close: ArrayLike<number>, quoteVolume: ArrayLike<number>, d: number, p = LISTING_PARAMS): boolean {
  if (d < p.minHistory) return false;
  const prior: number[] = [];
  for (let i = d - 30; i < d; i++) { if (!Number.isFinite(quoteVolume[i])) return false; prior.push(quoteVolume[i]); }
  for (let i = d - p.minHistory; i <= d; i++) if (!Number.isFinite(close[i])) return false;
  prior.sort((a, b) => a - b);
  const median = (prior[14] + prior[15]) / 2;
  return median >= p.minMedianQuoteVolume && quoteVolume[d] >= p.volumeMultiple * median && close[d] > open[d];
}
