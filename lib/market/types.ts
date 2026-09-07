export type SourceState = "ok" | "degraded" | "failed";

export interface SourceStatus {
  state: SourceState;
  detail?: string;
}

export interface SourceHealth {
  binanceSpot: SourceStatus;
  gateSpot: SourceStatus;
  binanceFutures: SourceStatus;
  announcements: SourceStatus;
}

export interface Candle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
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

export type PriceSource = "binance_ticker" | "completed_candle" | "none";
export type PriceValidationStatus =
  | "VALIDATED"
  | "BINANCE_ONLY"
  | "GATE_UNAVAILABLE"
  | "PRICE_MISMATCH"
  | "NO_VALID_PRICE";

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
