import type { Candle } from "./binance";

export interface Pivot {
  index: number;
  price: number;
  type: "high" | "low";
  time: number;
  confirmedAt: number;
  confirmed: true;
}

export interface DevelopingPivot {
  index: number;
  price: number;
  type: "high" | "low";
  time: number;
  confirmed: false;
}

export interface SwingState {
  confirmed: Pivot[];
  developing: DevelopingPivot | null;
}

export type StructureEvent = "BOS_BULLISH" | "BOS_BEARISH" | "CHOCH_BULLISH" | "CHOCH_BEARISH" | "NONE";

export interface StructureSnapshot {
  trend: "up" | "down" | "range";
  event: StructureEvent;
  level: number | null;
  brokenAt: number | null;
  confirmed: boolean;
  breakMode: "close" | "wick";
}

export function computeSwingState(candles: Candle[], deviationPct = 2): SwingState {
  if (candles.length < 3) return { confirmed: [], developing: null };

  const confirmed: Pivot[] = [];
  let trend: "up" | "down" | null = null;
  let extremeHigh = candles[0].high;
  let extremeHighIdx = 0;
  let extremeLow = candles[0].low;
  let extremeLowIdx = 0;

  const addPivot = (index: number, price: number, type: Pivot["type"], confirmedAt: number) => {
    const previous = confirmed.at(-1);
    if (previous?.index === index && previous.type === type) return;
    confirmed.push({ index, price, type, time: candles[index].closeTime, confirmedAt, confirmed: true });
  };

  for (let i = 1; i < candles.length; i++) {
    const candle = candles[i];
    if (candle.high > extremeHigh) { extremeHigh = candle.high; extremeHighIdx = i; }
    if (candle.low < extremeLow) { extremeLow = candle.low; extremeLowIdx = i; }

    if (trend === null) {
      const rise = ((candle.high - extremeLow) / extremeLow) * 100;
      const fall = ((extremeHigh - candle.low) / extremeHigh) * 100;
      if (rise >= deviationPct && extremeLowIdx < i) {
        addPivot(extremeLowIdx, extremeLow, "low", i);
        trend = "up";
        extremeHigh = candle.high;
        extremeHighIdx = i;
      } else if (fall >= deviationPct && extremeHighIdx < i) {
        addPivot(extremeHighIdx, extremeHigh, "high", i);
        trend = "down";
        extremeLow = candle.low;
        extremeLowIdx = i;
      }
      continue;
    }

    if (trend === "up") {
      const retrace = ((extremeHigh - candle.low) / extremeHigh) * 100;
      if (retrace >= deviationPct && extremeHighIdx < i) {
        addPivot(extremeHighIdx, extremeHigh, "high", i);
        trend = "down";
        extremeLow = candle.low;
        extremeLowIdx = i;
      }
    } else {
      const retrace = ((candle.high - extremeLow) / extremeLow) * 100;
      if (retrace >= deviationPct && extremeLowIdx < i) {
        addPivot(extremeLowIdx, extremeLow, "low", i);
        trend = "up";
        extremeHigh = candle.high;
        extremeHighIdx = i;
      }
    }
  }

  const developing: DevelopingPivot | null = trend === "up"
    ? { index: extremeHighIdx, price: extremeHigh, type: "high", time: candles[extremeHighIdx].closeTime, confirmed: false }
    : trend === "down"
      ? { index: extremeLowIdx, price: extremeLow, type: "low", time: candles[extremeLowIdx].closeTime, confirmed: false }
      : null;

  return { confirmed, developing };
}

export function computeZigZag(candles: Candle[], deviationPct = 2): Pivot[] {
  return computeSwingState(candles, deviationPct).confirmed;
}

function inferTrend(pivots: Pivot[]): StructureSnapshot["trend"] {
  const highs = pivots.filter((pivot) => pivot.type === "high").slice(-2);
  const lows = pivots.filter((pivot) => pivot.type === "low").slice(-2);
  if (highs.length < 2 || lows.length < 2) return "range";
  if (highs[1].price > highs[0].price && lows[1].price > lows[0].price) return "up";
  if (highs[1].price < highs[0].price && lows[1].price < lows[0].price) return "down";
  return "range";
}

export function detectStructure(
  candles: Candle[],
  pivots: Pivot[],
  breakMode: "close" | "wick" = "close"
): StructureSnapshot {
  let latest: StructureSnapshot | null = null;
  let latestPivotConfirmedAt = -1;

  for (const pivot of pivots) {
    for (let index = pivot.confirmedAt + 1; index < candles.length; index++) {
      const candle = candles[index];
      const broken = pivot.type === "high"
        ? (breakMode === "close" ? candle.close > pivot.price : candle.high > pivot.price)
        : (breakMode === "close" ? candle.close < pivot.price : candle.low < pivot.price);
      if (!broken) continue;

      const priorTrend = inferTrend(pivots.filter((candidate) => candidate.confirmedAt < index && candidate.index <= pivot.index));
      const bullish = pivot.type === "high";
      const event: StructureEvent = bullish
        ? (priorTrend === "down" ? "CHOCH_BULLISH" : "BOS_BULLISH")
        : (priorTrend === "up" ? "CHOCH_BEARISH" : "BOS_BEARISH");
      const candidate: StructureSnapshot = {
        trend: bullish ? "up" : "down",
        event,
        level: pivot.price,
        brokenAt: index,
        confirmed: true,
        breakMode,
      };
      if (!latest || index > (latest.brokenAt ?? -1) || (index === latest.brokenAt && pivot.confirmedAt > latestPivotConfirmedAt)) {
        latest = candidate;
        latestPivotConfirmedAt = pivot.confirmedAt;
      }
      break;
    }
  }

  if (latest) return latest;
  return {
    trend: inferTrend(pivots),
    event: "NONE",
    level: null,
    brokenAt: null,
    confirmed: false,
    breakMode,
  };
}
