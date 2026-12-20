import type { Candle } from "./binance";
import type { LiquidityZone } from "./smc";
import type { Pivot, StructureEvent, StructureSnapshot } from "./zigzag";

/**
 * Read-only summary of the 4h market structure the engine evaluated for one analysis.
 * Built from the exact pivots, structure snapshot and liquidity zones used for scoring; it never recomputes
 * or feeds back into the signal. For SHORT analyses (reciprocal-price view) everything is mapped back to real
 * prices: pivot highs/lows swap, buy/sell-side liquidity swaps, bullish/bearish events swap.
 */
export interface StructureSummary {
  timeframe: "4h";
  /** ZigZag reversal threshold used for confirmed pivots. */
  deviationPct: number;
  breakMode: "close" | "wick";
  /** Side of the analysis this structure came from (prices are always real prices). */
  analysisSide: "LONG" | "SHORT";
  trend: "up" | "down" | "range";
  event: StructureEvent;
  /** Pivot level broken by the latest BOS/CHoCH; null when no confirmed break. */
  eventLevel: number | null;
  /** Close time (epoch ms) of the completed candle that broke the level. */
  eventTime: number | null;
  /** Most recent confirmed pivots, oldest first. */
  pivots: Array<{ type: "high" | "low"; price: number; time: number; confirmedTime: number }>;
  /** Liquidity pools nearest the current price (up to `LIQUIDITY_PER_SIDE` above and below), ascending by level. */
  liquidity: Array<{
    side: "buy_side" | "sell_side";
    level: number;
    touches: number;
    swept: boolean;
    sweptTime: number | null;
    reclaimed: boolean;
    reclaimedTime: number | null;
  }>;
}

export const STRUCTURE_PIVOTS = 8;
export const LIQUIDITY_PER_SIDE = 3;

const swapEvent = (event: StructureEvent): StructureEvent =>
  event.includes("BULLISH") ? (event.replace("BULLISH", "BEARISH") as StructureEvent)
    : event.includes("BEARISH") ? (event.replace("BEARISH", "BULLISH") as StructureEvent) : event;

export function summarizeStructure(input: {
  candles: Candle[];
  pivots: Pivot[];
  structure: StructureSnapshot;
  zones: LiquidityZone[];
  deviationPct: number;
  short: boolean;
  /** Current real price, used only to choose the nearest liquidity pools. */
  realPrice: number;
}): StructureSummary {
  const { candles, pivots, structure, zones, short, realPrice } = input;
  const real = (value: number) => (short ? 1 / value : value);
  const closeAt = (index: number | null | undefined) =>
    index === null || index === undefined || !candles[index] ? null : candles[index].closeTime;
  const flipPivot = (type: "high" | "low") => (short ? (type === "high" ? "low" : "high") : type);
  const flipSide = (side: LiquidityZone["type"]) => (short ? (side === "buy_side" ? "sell_side" : "buy_side") : side);

  const pivotRows = pivots
    .filter((pivot) => Number.isFinite(pivot.price) && pivot.price > 0)
    .slice(-STRUCTURE_PIVOTS)
    .map((pivot) => ({
      type: flipPivot(pivot.type),
      price: real(pivot.price),
      time: pivot.time,
      confirmedTime: closeAt(pivot.confirmedAt) ?? pivot.time,
    }));

  const pools = zones
    .filter((zone) => Number.isFinite(zone.level) && zone.level > 0)
    .map((zone) => ({
      side: flipSide(zone.type),
      level: real(zone.level),
      touches: zone.touches,
      swept: zone.swept,
      sweptTime: zone.swept ? closeAt(zone.sweptIndex) : null,
      reclaimed: zone.reclaimed,
      reclaimedTime: zone.reclaimed ? closeAt(zone.reclaimedIndex) : null,
    }));
  const above = pools.filter((pool) => pool.level >= realPrice).sort((a, b) => a.level - b.level).slice(0, LIQUIDITY_PER_SIDE);
  const below = pools.filter((pool) => pool.level < realPrice).sort((a, b) => b.level - a.level).slice(0, LIQUIDITY_PER_SIDE);

  const trend = short
    ? (structure.trend === "up" ? "down" : structure.trend === "down" ? "up" : "range")
    : structure.trend;
  const eventLevel = structure.level !== null && Number.isFinite(structure.level) && structure.level > 0 ? real(structure.level) : null;

  return {
    timeframe: "4h",
    deviationPct: input.deviationPct,
    breakMode: structure.breakMode,
    analysisSide: short ? "SHORT" : "LONG",
    trend,
    event: short ? swapEvent(structure.event) : structure.event,
    eventLevel,
    eventTime: structure.confirmed ? closeAt(structure.brokenAt) : null,
    pivots: pivotRows,
    liquidity: [...below.reverse(), ...above],
  };
}
