import type { Fetcher } from "../http";
import type { Candle, Exchange, Instrument, KlineInterval, SourceStatus } from "../types";

/** Point-in-time snapshot of one perpetual contract. Last price is the only tradable price. */
export interface FuturesTicker {
  instrument: Instrument;
  /** Last traded price: the only price used for entries/stops. */
  lastPrice: number;
  /** Mark price: liquidation/funding reference. Never a tradable price. */
  markPrice: number | null;
  /** Index price: spot-composite reference. Never a tradable price. */
  indexPrice: number | null;
  /** Current/predicted funding rate as a fraction per funding interval. */
  fundingRate: number | null;
  nextFundingTime: number | null;
  fundingIntervalHours: number | null;
  quoteVolume24h: number;
  priceChangePercent24h: number;
  bid: number | null;
  ask: number | null;
  takerFeeRate: number | null;
  makerFeeRate: number | null;
  /** Provider snapshot time (epoch ms) when supplied. */
  snapshotTime: number | null;
}

export interface OpenInterestPoint {
  time: number;
  /** Open interest notional in quote currency. */
  openInterestValue: number;
}

export interface FundingPoint {
  time: number;
  rate: number;
}

export interface FuturesUniverse {
  exchange: Exchange;
  tickers: FuturesTicker[];
  excluded: Array<{ symbol: string; reason: string }>;
  health: SourceStatus;
}

export interface FuturesProvider {
  exchange: Exchange;
  label: string;
  loadUniverse(fetcher?: Fetcher): Promise<FuturesUniverse>;
  getKlines(instrument: Instrument, interval: KlineInterval, limit: number, fetcher?: Fetcher): Promise<Candle[]>;
  /** Hourly open interest history, newest last. */
  getOpenInterestHistory(instrument: Instrument, points: number, fetcher?: Fetcher): Promise<OpenInterestPoint[]>;
  /** Historical funding settlements in [start, end]. Used by research. */
  getFundingHistory(instrument: Instrument, start: number, end: number, fetcher?: Fetcher): Promise<FundingPoint[]>;
  /** Historical candles in [start, end] for research. */
  getHistoricalKlines(instrument: Instrument, interval: KlineInterval, start: number, end: number, fetcher?: Fetcher): Promise<Candle[]>;
}

export function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function positiveNumber(value: unknown): number | null {
  const number = finiteNumber(value);
  return number !== null && number > 0 ? number : null;
}

/** Same base exclusions as spot: stablecoins and leveraged tokens are not opportunities. */
export function excludedBase(base: string, stableBases: Set<string>): string | null {
  if (stableBases.has(base)) return "stablecoin base asset";
  if (/(UP|DOWN|BULL|BEAR)$/.test(base) && base.length > 4) return "leveraged token";
  return null;
}
