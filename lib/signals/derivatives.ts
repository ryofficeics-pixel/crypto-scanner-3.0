import type { FuturesTicker, OpenInterestPoint } from "../market/futures/types";

/** Contextual perpetual-futures facts for one instrument. Interpretations are descriptive, not signals. */
export interface DerivativesContext {
  exchange: string;
  fundingRatePct: number | null;
  fundingIntervalHours: number | null;
  nextFundingTime: number | null;
  /** (mark - index) / index, percent. Mark and index come from the same provider payload. */
  markIndexBasisPct: number | null;
  /** (last - mark) / mark, percent. */
  lastMarkDivergencePct: number | null;
  /** (perp last - spot last) / spot last, percent. Snapshots are close in time but not synchronized. */
  spotPerpPremiumPct: number | null;
  openInterestValue: number | null;
  oiChange4hPct: number | null;
  oiChange24hPct: number | null;
  /** Percent price change over the same 24h window as oiChange24hPct, from 1h candles. */
  priceChange24hPct: number | null;
  interpretation: string[];
  missing: string[];
}

function change(points: OpenInterestPoint[], hours: number): number | null {
  if (points.length <= hours) return null;
  const last = points.at(-1)!;
  const earlier = points.at(-1 - hours)!;
  // Require hourly spacing to avoid comparing misaligned windows.
  if (Math.abs(last.time - earlier.time - hours * 3_600_000) > 3_600_000) return null;
  return earlier.openInterestValue > 0 ? (last.openInterestValue / earlier.openInterestValue - 1) * 100 : null;
}

export function buildDerivativesContext(
  ticker: FuturesTicker,
  openInterest: OpenInterestPoint[] | null,
  spotLast: number | null,
  priceChange24hPct: number | null
): DerivativesContext {
  const missing: string[] = [];
  const fundingRatePct = ticker.fundingRate !== null ? ticker.fundingRate * 100 : null;
  if (fundingRatePct === null) missing.push("funding rate");
  else if (!ticker.fundingIntervalHours) missing.push("funding interval");
  const markIndexBasisPct = ticker.markPrice && ticker.indexPrice ? (ticker.markPrice / ticker.indexPrice - 1) * 100 : null;
  if (markIndexBasisPct === null) missing.push("mark/index basis");
  const lastMarkDivergencePct = ticker.markPrice ? (ticker.lastPrice / ticker.markPrice - 1) * 100 : null;
  const spotPerpPremiumPct = spotLast && spotLast > 0 ? (ticker.lastPrice / spotLast - 1) * 100 : null;
  if (openInterest === null || openInterest.length === 0) missing.push("open interest");
  const oiChange4hPct = openInterest ? change(openInterest, 4) : null;
  const oiChange24hPct = openInterest ? change(openInterest, 24) : null;

  const interpretation: string[] = [];
  if (fundingRatePct !== null && ticker.fundingIntervalHours) {
    const per8h = fundingRatePct * 8 / ticker.fundingIntervalHours;
    if (per8h >= 0.1) interpretation.push("Funding strongly positive: long positioning may be crowded. Not a standalone reversal signal.");
    else if (per8h <= -0.1) interpretation.push("Funding strongly negative: short positioning may be crowded. Not a standalone reversal signal.");
  }
  if (oiChange24hPct !== null && priceChange24hPct !== null) {
    const oiUp = oiChange24hPct > 5;
    const oiDown = oiChange24hPct < -5;
    if (oiUp && priceChange24hPct > 0) interpretation.push("Price and open interest both rising: new positioning is entering; direction of the new positions is not observable.");
    if (oiUp && priceChange24hPct < 0) interpretation.push("Price falling while open interest rises: positioning is increasing into the decline; not automatically bearish.");
    if (oiDown) interpretation.push("Open interest falling: positions are closing or being liquidated; direction cannot be inferred from OI alone.");
  }
  if (markIndexBasisPct !== null && Math.abs(markIndexBasisPct) >= 0.5) interpretation.push(`Perpetual mark trades ${markIndexBasisPct > 0 ? "above" : "below"} index by ${Math.abs(markIndexBasisPct).toFixed(2)}%.`);
  return {
    exchange: ticker.instrument.exchange,
    fundingRatePct,
    fundingIntervalHours: ticker.fundingIntervalHours,
    nextFundingTime: ticker.nextFundingTime,
    markIndexBasisPct,
    lastMarkDivergencePct,
    spotPerpPremiumPct,
    openInterestValue: openInterest?.at(-1)?.openInterestValue ?? null,
    oiChange4hPct,
    oiChange24hPct,
    priceChange24hPct,
    interpretation,
    missing,
  };
}

/** Last-vs-mark sanity check. Last is tradable; mark is a reference. Large divergence means a bad or stale print. */
export const LAST_MARK_MAX_DIVERGENCE = 0.02;

export function validateFuturesPrice(ticker: FuturesTicker): { ok: boolean; status: "VALIDATED" | "MARK_UNAVAILABLE" | "PRICE_MISMATCH"; divergence: number | null } {
  if (!ticker.markPrice) return { ok: true, status: "MARK_UNAVAILABLE", divergence: null };
  const divergence = Math.abs(ticker.lastPrice - ticker.markPrice) / ticker.markPrice;
  return divergence > LAST_MARK_MAX_DIVERGENCE
    ? { ok: false, status: "PRICE_MISMATCH", divergence }
    : { ok: true, status: "VALIDATED", divergence };
}
