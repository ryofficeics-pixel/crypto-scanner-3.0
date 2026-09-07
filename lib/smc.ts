import type { Candle } from "./binance";
import type { Pivot } from "./zigzag";

export interface OrderBlock {
  index: number;
  type: "bullish" | "bearish";
  top: number;
  bottom: number;
  time: number;
  mitigated: boolean;
}

export interface FairValueGap {
  index: number;
  type: "bullish" | "bearish";
  top: number;
  bottom: number;
  filled: boolean;
}

export interface LiquidityZone {
  type: "buy_side" | "sell_side";
  level: number;
  touches: number;
  firstIndex: number;
  lastIndex: number;
  confirmedAt: number;
  swept: boolean;
  sweptIndex?: number;
  reclaimed: boolean;
  reclaimedIndex?: number;
}

const IMPULSE_THRESHOLD = 0.012;
const LIQUIDITY_TOLERANCE_PCT = 0.5;

export function findOrderBlocks(candles: Candle[]): OrderBlock[] {
  const blocks: OrderBlock[] = [];
  for (let index = 1; index < candles.length - 1; index++) {
    const current = candles[index];
    const next = candles[index + 1];
    const move = (next.close - current.close) / current.close;
    if (current.close < current.open && move >= IMPULSE_THRESHOLD) {
      blocks.push({ index, type: "bullish", top: current.high, bottom: current.low, time: current.closeTime, mitigated: false });
    } else if (current.close > current.open && move <= -IMPULSE_THRESHOLD) {
      blocks.push({ index, type: "bearish", top: current.high, bottom: current.low, time: current.closeTime, mitigated: false });
    }
  }

  for (const block of blocks) {
    block.mitigated = candles.slice(block.index + 2).some((candle) => candle.low <= block.top && candle.high >= block.bottom);
  }
  return blocks.slice(-15);
}

export function findFairValueGaps(candles: Candle[]): FairValueGap[] {
  const gaps: FairValueGap[] = [];
  for (let index = 2; index < candles.length; index++) {
    const previous = candles[index - 2];
    const current = candles[index];
    if (previous.high < current.low) {
      gaps.push({ index: index - 1, type: "bullish", top: current.low, bottom: previous.high, filled: false });
    } else if (previous.low > current.high) {
      gaps.push({ index: index - 1, type: "bearish", top: previous.low, bottom: current.high, filled: false });
    }
  }

  for (const gap of gaps) {
    gap.filled = candles.slice(gap.index + 2).some((candle) => candle.low <= gap.top && candle.high >= gap.bottom);
  }
  return gaps.slice(-10);
}

function buildZones(points: Pivot[], type: LiquidityZone["type"], tolerancePct: number): LiquidityZone[] {
  const zones: LiquidityZone[] = [];
  const used = new Set<number>();
  for (let index = 0; index < points.length; index++) {
    if (used.has(index)) continue;
    const cluster = [points[index]];
    for (let candidate = index + 1; candidate < points.length; candidate++) {
      if (used.has(candidate)) continue;
      const distance = Math.abs(points[index].price - points[candidate].price) / points[index].price * 100;
      if (distance <= tolerancePct) {
        cluster.push(points[candidate]);
        used.add(candidate);
      }
    }
    used.add(index);
    if (cluster.length < 2) continue;
    zones.push({
      type,
      level: cluster.reduce((sum, point) => sum + point.price, 0) / cluster.length,
      touches: cluster.length,
      firstIndex: Math.min(...cluster.map((point) => point.index)),
      lastIndex: Math.max(...cluster.map((point) => point.index)),
      confirmedAt: Math.max(...cluster.map((point) => point.confirmedAt)),
      swept: false,
      reclaimed: false,
    });
  }
  return zones;
}

// Terminology follows the referenced SMC implementation: liquidity above clustered highs is buy-side,
// while liquidity below clustered lows is sell-side. A pool is a sweep target, not support or resistance.
export function findLiquidityZones(
  pivots: Pivot[],
  candles: Candle[] = [],
  tolerancePct = LIQUIDITY_TOLERANCE_PCT
): LiquidityZone[] {
  const zones = [
    ...buildZones(pivots.filter((pivot) => pivot.type === "high"), "buy_side", tolerancePct),
    ...buildZones(pivots.filter((pivot) => pivot.type === "low"), "sell_side", tolerancePct),
  ];

  for (const zone of zones) {
    for (let index = zone.confirmedAt; index < candles.length; index++) {
      const candle = candles[index];
      const swept = zone.type === "buy_side" ? candle.high > zone.level : candle.low < zone.level;
      if (!swept) continue;
      zone.swept = true;
      zone.sweptIndex = index;
      for (let reclaimIndex = index; reclaimIndex < Math.min(candles.length, index + 4); reclaimIndex++) {
        const close = candles[reclaimIndex].close;
        const reclaimed = zone.type === "buy_side" ? close < zone.level : close > zone.level;
        if (reclaimed) {
          zone.reclaimed = true;
          zone.reclaimedIndex = reclaimIndex;
          break;
        }
      }
      break;
    }
  }

  return zones.sort((a, b) => a.level - b.level);
}
