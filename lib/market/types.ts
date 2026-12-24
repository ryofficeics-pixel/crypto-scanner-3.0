/**
 * Source states. Lowercase values are kept for backwards compatibility with v5 clients.
 * - ok: data loaded and validated
 * - degraded: data loaded but some rows/batches were rejected or a non-critical part failed
 * - failed: request failed or payload unusable
 * - not_configured: source intentionally not requested for this scan mode
 * - stale: data older than its freshness budget
 */
export type SourceState = "ok" | "degraded" | "failed" | "not_configured" | "stale";

export type ErrorCategory =
  | "timeout"
  | "network"
  | "rate_limited"
  | "ip_banned"
  | "geo_restricted"
  | "http_4xx"
  | "http_5xx"
  | "malformed"
  | "budget_exceeded"
  | "validation";

export interface SourceStatus {
  state: SourceState;
  detail?: string;
  /** Whether a failure of this source blocks signals that depend on it. */
  critical?: boolean;
  latencyMs?: number;
  errorCategory?: ErrorCategory;
  /** ISO timestamp of the last successful load in this request. */
  lastSuccess?: string;
}

export interface SourceHealth {
  binanceSpot: SourceStatus;
  gateSpot: SourceStatus;
  binanceFutures: SourceStatus;
  announcements: SourceStatus;
  /** Spot instrument metadata (status, tick size, lot size). Added in schema 2. */
  spotInstruments?: SourceStatus;
  /** Perpetual futures market data from the selected provider. Added in schema 2. */
  futures?: SourceStatus;
  /** Gate USDT perpetual provider status when it was attempted. Added in schema 2. */
  gateFutures?: SourceStatus;
  /** BTC daily candles for the spot BTC SMA100 gate (v6.1.0). Failed → spot signals are blocked. */
  btcDaily?: SourceStatus;
  /** Tokenized-stock tags used to keep spot crypto-only (6.10.0). Degraded → dated built-in list. */
  tokenizedStocks?: SourceStatus;
}

export type MarketType = "SPOT" | "USDT_PERPETUAL";
export type Exchange = "BINANCE" | "GATE";

/** Canonical instrument identity. Symbol alone is never a global identity. */
export interface Instrument {
  exchange: Exchange;
  marketType: MarketType;
  /** Normalized BASE+QUOTE symbol, e.g. BTCUSDT. */
  symbol: string;
  /** Provider-native symbol, e.g. BTC_USDT on Gate. */
  nativeSymbol: string;
  baseAsset: string;
  quoteAsset: string;
  settleAsset: string | null;
  status: string;
  contractType: string | null;
  tickSize: number | null;
  stepSize: number | null;
  minQty: number | null;
  minNotional: number | null;
  /** Base units per contract for contract-denominated perpetuals. */
  contractSize: number | null;
  listingTime: number | null;
  deliveryTime: number | null;
}

export function instrumentKey(instrument: Pick<Instrument, "exchange" | "marketType" | "symbol">): string {
  return `${instrument.exchange}:${instrument.marketType}:${instrument.symbol}`;
}

export interface Candle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
  /** Quote-asset volume when the provider supplies it. */
  quoteVolume?: number;
  /** Trade count when the provider supplies it. */
  trades?: number;
  /** Taker-buy base volume when the provider supplies it. */
  takerBuyVolume?: number;
}

export type KlineInterval = "15m" | "1h" | "4h";

export interface MarketTicker {
  symbol: string;
  lastPrice: number;
  priceChangePercent: number;
  quoteVolume: number;
  shortTermChangePercent: number | null;
}

export interface ScanCandidate extends MarketTicker {
  candidateReasons: string[];
  discoveryScore: number;
}

export type PriceSource = "binance_ticker" | "gate_ticker" | "completed_candle" | "futures_last" | "none";
export type PriceValidationStatus =
  | "VALIDATED"
  | "BINANCE_ONLY"
  | "GATE_UNAVAILABLE"
  | "PRICE_MISMATCH"
  | "NO_VALID_PRICE"
  /** Perpetual: last price could not be checked against mark price. */
  | "MARK_UNAVAILABLE"
  /** Spot holding priced from Gate only (not listed on Binance spot): no independent cross-check. */
  | "GATE_ONLY";

export interface PriceValidation {
  price: number | null;
  priceSource: PriceSource;
  binancePrice: number | null;
  gatePrice: number | null;
  priceDiscrepancyPct: number | null;
  priceValidated: boolean;
  priceValidationStatus: PriceValidationStatus;
}

export interface MarketOverview {
  tickers: MarketTicker[];
  health: SourceStatus;
}

/** USDT-quoted symbol: 1–24 ASCII uppercase letters/digits as base (single-letter bases such as W, U are real listings). Non-ASCII names fail closed. */
export const USDT_SYMBOL_RE = /^[A-Z0-9]{1,24}USDT$/;
export const isUsdtSymbol = (symbol: string): boolean => USDT_SYMBOL_RE.test(symbol);
