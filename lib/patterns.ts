import type { Candle } from "./binance";
import type { Pivot } from "./zigzag";

export type PatternType =
  | "double_bottom"
  | "double_top"
  | "triangle_compression"
  | "head_and_shoulders"
  | "inverse_head_and_shoulders"
  | "ascending_wedge"
  | "descending_wedge"
  | "none";

export type PatternStatus = "FORMING" | "CONFIRMED" | "FAILED" | "NONE";

export interface PatternResult {
  type: PatternType;
  status: PatternStatus;
  confidence: number;
  description: string;
  bearish: boolean;
  confirmedAt: number | null;
}

const EQUAL_TOLERANCE_PCT = 1.5;

function percentDifference(a: number, b: number): number {
  return Math.abs(a - b) / Math.abs(a || 1) * 100;
}

function latestBreak(candles: Candle[], start: number, level: number, direction: "above" | "below"): number | null {
  for (let index = start; index < candles.length; index++) {
    if (direction === "above" ? candles[index].close > level : candles[index].close < level) return index;
  }
  return null;
}

function doublePattern(pivots: Pivot[], candles: Candle[], type: "low" | "high"): PatternResult | null {
  const points = pivots.filter((pivot) => pivot.type === type).slice(-2);
  if (points.length < 2 || percentDifference(points[0].price, points[1].price) > EQUAL_TOLERANCE_PCT) return null;
  const between = pivots.filter((pivot) => pivot.index > points[0].index && pivot.index < points[1].index && pivot.type !== type);
  const neckline = between.at(-1)?.price;
  if (!neckline) return null;
  const breakDirection = type === "low" ? "above" : "below";
  const confirmedAt = latestBreak(candles, points[1].confirmedAt + 1, neckline, breakDirection);
  const failureAt = latestBreak(candles, points[1].confirmedAt + 1, type === "low" ? Math.min(...points.map((p) => p.price)) : Math.max(...points.map((p) => p.price)), type === "low" ? "below" : "above");
  const failed = failureAt !== null && (confirmedAt === null || failureAt < confirmedAt);
  const status: PatternStatus = failed ? "FAILED" : confirmedAt !== null ? "CONFIRMED" : "FORMING";
  return {
    type: type === "low" ? "double_bottom" : "double_top",
    status,
    confidence: status === "CONFIRMED" ? 0.72 : status === "FORMING" ? 0.45 : 0.1,
    description: `${type === "low" ? "Double bottom" : "Double top"} ${status.toLowerCase()}`,
    bearish: type === "high",
    confirmedAt,
  };
}

function threePointPattern(pivots: Pivot[], candles: Candle[], type: "low" | "high"): PatternResult | null {
  const points = pivots.filter((pivot) => pivot.type === type).slice(-3);
  if (points.length < 3) return null;
  const [left, head, right] = points;
  const headValid = type === "low"
    ? head.price < left.price && head.price < right.price
    : head.price > left.price && head.price > right.price;
  if (!headValid || percentDifference(left.price, right.price) > 4) return null;
  const neckPoints = pivots.filter((pivot) => pivot.type !== type && pivot.index > left.index && pivot.index < right.index);
  if (neckPoints.length < 2) return null;
  const neckline = neckPoints.reduce((sum, point) => sum + point.price, 0) / neckPoints.length;
  const confirmedAt = latestBreak(candles, right.confirmedAt + 1, neckline, type === "low" ? "above" : "below");
  const failureAt = latestBreak(candles, right.confirmedAt + 1, head.price, type === "low" ? "below" : "above");
  const failed = failureAt !== null && (confirmedAt === null || failureAt < confirmedAt);
  const status: PatternStatus = failed ? "FAILED" : confirmedAt === null ? "FORMING" : "CONFIRMED";
  return {
    type: type === "low" ? "inverse_head_and_shoulders" : "head_and_shoulders",
    status,
    confidence: status === "FAILED" ? 0.1 : status === "FORMING" ? 0.5 : 0.78,
    description: `${type === "low" ? "Inverse H&S" : "H&S"} ${status.toLowerCase()}`,
    bearish: type === "high",
    confirmedAt,
  };
}

function slope(points: Pivot[]): number {
  if (points.length < 2) return 0;
  const first = points[0];
  const last = points.at(-1)!;
  return (last.price - first.price) / Math.abs(first.price || 1) / Math.max(1, last.index - first.index);
}

function compressionPattern(pivots: Pivot[], candles: Candle[]): PatternResult | null {
  const highs = pivots.filter((pivot) => pivot.type === "high").slice(-3);
  const lows = pivots.filter((pivot) => pivot.type === "low").slice(-3);
  if (highs.length < 3 || lows.length < 3) return null;
  const highSlope = slope(highs);
  const lowSlope = slope(lows);
  let type: PatternType | null = null;
  let bearish = false;
  if (highSlope < 0 && lowSlope > 0) type = "triangle_compression";
  else if (highSlope > 0 && lowSlope > highSlope) { type = "ascending_wedge"; bearish = true; }
  else if (highSlope < lowSlope && highSlope < 0 && lowSlope < 0) type = "descending_wedge";
  if (!type) return null;

  const lastPivot = pivots.at(-1)!;
  const upper = highs.at(-1)!.price;
  const lower = lows.at(-1)!.price;
  const upBreak = latestBreak(candles, lastPivot.confirmedAt + 1, upper, "above");
  const downBreak = latestBreak(candles, lastPivot.confirmedAt + 1, lower, "below");
  const confirmedAt = bearish ? downBreak : upBreak;
  const failedAt = bearish ? upBreak : downBreak;
  const status: PatternStatus = failedAt !== null && (confirmedAt === null || failedAt < confirmedAt)
    ? "FAILED"
    : confirmedAt !== null ? "CONFIRMED" : "FORMING";
  return { type, status, confidence: status === "CONFIRMED" ? 0.68 : status === "FORMING" ? 0.4 : 0.1, description: `${type.replaceAll("_", " ")} ${status.toLowerCase()}`, bearish, confirmedAt };
}

export interface VolumeContext {
  recentVolumes: number[];
  volumeAvg20: number;
}

export function detectPattern(pivots: Pivot[], candles: Candle[], volume?: VolumeContext): PatternResult {
  const none: PatternResult = { type: "none", status: "NONE", confidence: 0, description: "No confirmed chart pattern", bearish: false, confirmedAt: null };
  if (pivots.length < 4) return none;
  const result = threePointPattern(pivots, candles, "low")
    ?? threePointPattern(pivots, candles, "high")
    ?? doublePattern(pivots, candles, "low")
    ?? doublePattern(pivots, candles, "high")
    ?? compressionPattern(pivots, candles)
    ?? none;
  if (result.status !== "CONFIRMED" || !volume || result.confirmedAt === null || volume.volumeAvg20 <= 0) return result;
  const eventVolume = candles[result.confirmedAt]?.volume ?? 0;
  return eventVolume >= volume.volumeAvg20 * 1.2 ? result : { ...result, confidence: result.confidence * 0.75 };
}
