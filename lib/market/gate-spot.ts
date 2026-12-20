import { INTERVAL_MS, KLINES_LIMIT, sanitizeCandles } from "./binance";
import { fetchJson, MarketDataError, type Fetcher } from "./http";
import { finiteNumber, positiveNumber } from "./futures/types";
import type { Candle, Instrument, KlineInterval } from "./types";
import { isUsdtSymbol } from "./types";

/**
 * Gate spot adapter, used only for pinned holdings that are not listed on Binance spot.
 * Public endpoints, no keys. Fails closed on malformed or untradable pairs.
 */
const BASE_URL = "https://api.gateio.ws/api/v4/spot";

export interface GateSpotSnapshot {
  instrument: Instrument;
  lastPrice: number;
  bid: number | null;
  ask: number | null;
  quoteVolume24h: number;
  priceChangePercent24h: number;
  /** Taker fee as a fraction (Gate reports percent, e.g. "0.2" → 0.002). */
  takerFeeRate: number | null;
}

export function toGatePair(symbol: string): string {
  if (!isUsdtSymbol(symbol)) throw new MarketDataError(`Invalid symbol ${symbol}`, "Gate spot", "validation");
  return `${symbol.slice(0, -4)}_USDT`;
}

/** Gate spot candle row: [t(sec), quoteVolume, close, high, low, open, baseVolume, closed]. */
export function parseGateSpotCandle(row: unknown, interval: KlineInterval): Candle | null {
  if (!Array.isArray(row) || row.length < 7) return null;
  const t = finiteNumber(row[0]);
  const quote = finiteNumber(row[1]);
  const close = positiveNumber(row[2]);
  const high = positiveNumber(row[3]);
  const low = positiveNumber(row[4]);
  const open = positiveNumber(row[5]);
  const base = finiteNumber(row[6]);
  if (t === null || open === null || high === null || low === null || close === null || base === null || base < 0) return null;
  if (high < Math.max(open, close) || low > Math.min(open, close)) return null;
  if (row.length >= 8 && String(row[7]) === "false") return null;
  const openTime = t * 1_000;
  const candle: Candle = { openTime, open, high, low, close, volume: base, closeTime: openTime + INTERVAL_MS[interval] - 1 };
  if (quote !== null && quote >= 0) candle.quoteVolume = quote;
  return candle;
}

export function parseGateSpotSnapshot(symbol: string, pair: unknown, tickers: unknown): GateSpotSnapshot {
  const meta = pair && typeof pair === "object" ? pair as Record<string, unknown> : null;
  const ticker = Array.isArray(tickers) && tickers[0] && typeof tickers[0] === "object" ? tickers[0] as Record<string, unknown> : null;
  if (!meta || !ticker) throw new MarketDataError(`Gate spot ${symbol} payload malformed`, "Gate spot", "malformed");
  if (meta.trade_status !== "tradable") throw new MarketDataError(`Gate spot ${symbol} is not tradable (${String(meta.trade_status)})`, "Gate spot", "validation");
  if (meta.quote !== "USDT") throw new MarketDataError(`Gate spot ${symbol} quote is not USDT`, "Gate spot", "validation");
  const lastPrice = positiveNumber(ticker.last);
  const quoteVolume = finiteNumber(ticker.quote_volume);
  const change = finiteNumber(ticker.change_percentage);
  if (lastPrice === null || quoteVolume === null || quoteVolume < 0) throw new MarketDataError(`Gate spot ${symbol} has no valid price`, "Gate spot", "validation");
  const precision = finiteNumber(meta.precision);
  const amountPrecision = finiteNumber(meta.amount_precision);
  const fee = positiveNumber(meta.fee);
  return {
    instrument: {
      exchange: "GATE", marketType: "SPOT", symbol, nativeSymbol: String(meta.id ?? toGatePair(symbol)),
      baseAsset: String(meta.base ?? symbol.slice(0, -4)), quoteAsset: "USDT", settleAsset: null, status: "TRADING",
      contractType: null,
      tickSize: precision !== null ? 10 ** -precision : null,
      stepSize: amountPrecision !== null ? 10 ** -amountPrecision : null,
      minQty: positiveNumber(meta.min_base_amount), minNotional: positiveNumber(meta.min_quote_amount),
      contractSize: null, listingTime: (positiveNumber(meta.buy_start) ?? 0) * 1_000 || null, deliveryTime: null,
    },
    lastPrice,
    bid: positiveNumber(ticker.highest_bid),
    ask: positiveNumber(ticker.lowest_ask),
    quoteVolume24h: quoteVolume,
    priceChangePercent24h: change ?? 0,
    takerFeeRate: fee !== null ? fee / 100 : null,
  };
}

export async function getGateSpotSnapshot(symbol: string, fetcher: Fetcher = fetch): Promise<GateSpotSnapshot> {
  const pair = toGatePair(symbol);
  const options = { source: "Gate spot", timeoutMs: 6_000, retries: 1, fetcher };
  const [meta, tickers] = await Promise.all([
    fetchJson(`${BASE_URL}/currency_pairs/${pair}`, options),
    fetchJson(`${BASE_URL}/tickers?currency_pair=${pair}`, options),
  ]);
  return parseGateSpotSnapshot(symbol, meta, tickers);
}

export async function getGateSpotKlines(nativeSymbol: string, interval: KlineInterval, limit = KLINES_LIMIT, fetcher: Fetcher = fetch, now = Date.now()): Promise<Candle[]> {
  const payload = await fetchJson(`${BASE_URL}/candlesticks?currency_pair=${encodeURIComponent(nativeSymbol)}&interval=${interval}&limit=${limit + 1}`, { source: "Gate spot", timeoutMs: 8_000, retries: 1, fetcher });
  if (!Array.isArray(payload)) throw new MarketDataError(`Gate spot ${nativeSymbol} ${interval} payload was not an array`, "Gate spot", "malformed");
  const parsed = payload.map((row) => parseGateSpotCandle(row, interval)).filter((item): item is Candle => item !== null);
  const candles = sanitizeCandles(parsed, now).candles;
  if (candles.length === 0) throw new MarketDataError(`Gate spot returned no completed ${interval} candles for ${nativeSymbol}`, "Gate spot", "malformed");
  return candles.slice(-limit);
}

export async function getGateSpotMultiTimeframe(nativeSymbol: string, fetcher: Fetcher = fetch) {
  const [m15, h1, h4] = await Promise.all([
    getGateSpotKlines(nativeSymbol, "15m", KLINES_LIMIT, fetcher),
    getGateSpotKlines(nativeSymbol, "1h", KLINES_LIMIT, fetcher),
    getGateSpotKlines(nativeSymbol, "4h", KLINES_LIMIT, fetcher),
  ]);
  return { m15, h1, h4, candlePolicy: "completed_only" as const };
}
