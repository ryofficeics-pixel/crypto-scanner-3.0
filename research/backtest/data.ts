import type { Candle, Instrument, MarketTicker } from "@/lib/market/types";
import type { FundingEvent } from "./simulator";

export interface SymbolSeries {
  symbol: string;
  instrument: Instrument | null;
  m15: Candle[];
  h1: Candle[];
  h4: Candle[];
  /** Funding settlements (perpetuals only), ascending. */
  funding: FundingEvent[];
}

export interface Dataset {
  marketType: "SPOT" | "USDT_PERPETUAL";
  exchange: string;
  start: number;
  end: number;
  series: Map<string, SymbolSeries>;
}

/** Index of the last candle whose close time is <= time, or -1. Binary search over ascending candles. */
export function endIndex(candles: Candle[], time: number): number {
  let low = 0;
  let high = candles.length - 1;
  let answer = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (candles[middle].closeTime <= time) { answer = middle; low = middle + 1; } else high = middle - 1;
  }
  return answer;
}

/** Point-in-time window of at most `size` completed candles ending at or before `time`. */
export function windowAt(candles: Candle[], time: number, size = 250): Candle[] {
  const end = endIndex(candles, time);
  return end < 0 ? [] : candles.slice(Math.max(0, end - size + 1), end + 1);
}

/** Synthetic 24h ticker from completed 1h candles only. */
export function tickerAt(symbol: string, h1Window: Candle[]): MarketTicker | null {
  if (h1Window.length < 25) return null;
  const latest = h1Window.at(-1)!;
  const dayAgo = h1Window.at(-25)!;
  const hourAgo = h1Window.at(-2)!;
  return {
    symbol,
    lastPrice: latest.close,
    priceChangePercent: (latest.close - dayAgo.close) / dayAgo.close * 100,
    quoteVolume: h1Window.slice(-24).reduce((sum, candle) => sum + (candle.quoteVolume ?? candle.close * candle.volume), 0),
    shortTermChangePercent: (latest.close - hourAgo.close) / hourAgo.close * 100,
  };
}

/** Last funding settlement at or before `time` (point-in-time), else null. */
export function fundingAt(events: FundingEvent[], time: number): FundingEvent | null {
  let answer: FundingEvent | null = null;
  for (const event of events) {
    if (event.time <= time) answer = event; else break;
  }
  return answer;
}
