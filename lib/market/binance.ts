import { rankCandidates, type CandidateOptions } from "./candidates";
import { errorCategory, errorMessage, fetchJson, type Fetcher } from "./http";
import type { Candle, Instrument, KlineInterval, MarketOverview, MarketTicker, ScanCandidate, SourceStatus } from "./types";
import { isUsdtSymbol } from "./types";
import { isLeveragedToken } from "./futures/types";

const BASE_URL = "https://data-api.binance.vision";
/**
 * Fiat-pegged or stablecoin base assets. Pairs of these against USDT are not tradable opportunities.
 * Explicit list: review when Binance lists new stablecoins.
 */
export const STABLE_BASES = new Set([
  "USDC", "FDUSD", "TUSD", "BUSD", "DAI", "USDP", "EUR", "EURI", "AEUR", "USD1", "RLUSD", "PYUSD", "USDE", "USDS",
  "XUSD", "BFUSD", "FRAX", "GUSD", "LUSD", "UST", "USTC", "SUSD", "USDD", "USDJ", "PAX", "TRY", "BRL", "GBP", "AUD", "USDT",
  "U", "RWUSD", "KGST",
]);
const STABLES = new Set([...STABLE_BASES].map((base) => `${base}USDT`));
const ROLLING_BATCH = 100;
/** Binance keeps the last 24h row of delisted pairs. Live pairs were at most 40 minutes old, dead ones days. */
const MAX_TICKER_AGE_MS = 2 * 3_600_000;
export const KLINES_LIMIT = 250;

function finitePositive(value: unknown): number | null {
  const number = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
}

function parseTicker(item: unknown): Omit<MarketTicker, "shortTermChangePercent"> | null {
  if (!item || typeof item !== "object") return null;
  const row = item as Record<string, unknown>;
  const symbol = typeof row.symbol === "string" ? row.symbol : "";
  const lastPrice = finitePositive(row.lastPrice);
  const quoteVolume = finitePositive(row.quoteVolume);
  const change = typeof row.priceChangePercent === "string" || typeof row.priceChangePercent === "number"
    ? Number(row.priceChangePercent)
    : NaN;
  if (!symbol.endsWith("USDT") || !lastPrice || !quoteVolume || !Number.isFinite(change)) return null;
  if (STABLES.has(symbol) || isLeveragedToken(symbol.slice(0, -4))) return null;
  return { symbol, lastPrice, quoteVolume, priceChangePercent: change };
}

async function getRollingChanges(symbols: string[], fetcher: Fetcher): Promise<{ values: Map<string, number>; failedBatches: number }> {
  const batches: string[][] = [];
  for (let index = 0; index < symbols.length; index += ROLLING_BATCH) {
    batches.push(symbols.slice(index, index + ROLLING_BATCH));
  }
  const responses = await Promise.allSettled(batches.map(async (batch) => {
    const query = encodeURIComponent(JSON.stringify(batch));
    const payload = await fetchJson(`${BASE_URL}/api/v3/ticker?symbols=${query}&windowSize=1h`, {
      source: "Binance rolling ticker",
      timeoutMs: 5_000,
      retries: 1,
      fetcher,
    });
    if (!Array.isArray(payload)) throw new Error("rolling ticker payload was not an array");
    return payload;
  }));

  const values = new Map<string, number>();
  let failedBatches = 0;
  for (const response of responses) {
    if (response.status === "rejected") { failedBatches++; continue; }
    for (const item of response.value) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const symbol = typeof row.symbol === "string" ? row.symbol : "";
      const change = typeof row.priceChangePercent === "string" || typeof row.priceChangePercent === "number"
        ? Number(row.priceChangePercent)
        : NaN;
      if (symbol && Number.isFinite(change) && !values.has(symbol)) values.set(symbol, change);
    }
  }
  return { values, failedBatches };
}

/**
 * `rolling1h: false` skips the 1h-change batches (one heavy request per 100 symbols) for callers that do not rank spot
 * candidates; `shortTermChangePercent` is then null, never estimated.
 */
export async function getMarketOverview(fetcher: Fetcher = fetch, options: { rolling1h?: boolean; now?: number } = {}): Promise<MarketOverview> {
  const payload = await fetchJson(`${BASE_URL}/api/v3/ticker/24hr`, {
    source: "Binance 24h tickers",
    timeoutMs: 6_000,
    retries: 1,
    fetcher,
  });
  if (!Array.isArray(payload)) throw new Error("Binance ticker payload was not an array");

  const oldest = (options.now ?? Date.now()) - MAX_TICKER_AGE_MS;
  const bySymbol = new Map<string, Omit<MarketTicker, "shortTermChangePercent">>();
  let malformed = 0;
  let duplicates = 0;
  for (const item of payload) {
    if (!item || typeof item !== "object") { malformed++; continue; }
    const symbol = typeof (item as Record<string, unknown>).symbol === "string"
      ? (item as Record<string, unknown>).symbol as string
      : "";
    // Non-ASCII names are unsupported everywhere downstream: selecting one only wastes a slot on a certain failure.
    if (symbol && (!isUsdtSymbol(symbol) || STABLES.has(symbol) || isLeveragedToken(symbol.slice(0, -4)))) continue;
    const closeTime = Number((item as Record<string, unknown>).closeTime);
    if (Number.isFinite(closeTime) && closeTime < oldest) continue; // delisted or halted: its "24h" change is days old
    const ticker = parseTicker(item);
    if (!ticker) {
      const row = item as Record<string, unknown>;
      const last = Number(row.lastPrice);
      const volume = Number(row.quoteVolume);
      const change = Number(row.priceChangePercent);
      if (Number.isFinite(last) && Number.isFinite(volume) && Number.isFinite(change) && (last <= 0 || volume <= 0)) continue;
      malformed++;
      continue;
    }
    if (bySymbol.has(ticker.symbol)) { duplicates++; continue; }
    bySymbol.set(ticker.symbol, ticker);
  }
  if (bySymbol.size === 0) throw new Error("Binance returned no valid USDT tickers");

  const rolling = options.rolling1h === false ? { values: new Map<string, number>(), failedBatches: 0 } : await getRollingChanges([...bySymbol.keys()], fetcher);
  const tickers = [...bySymbol.values()].map((ticker) => ({
    ...ticker,
    shortTermChangePercent: rolling.values.get(ticker.symbol) ?? null,
  }));
  const degraded = malformed > 0 || duplicates > 0 || rolling.failedBatches > 0;
  return {
    tickers,
    health: degraded
      ? { state: "degraded", detail: `${malformed} malformed, ${duplicates} duplicate rows, ${rolling.failedBatches} rolling batches failed` }
      : { state: "ok" },
  };
}

const optionalAmount = (value: unknown): number | undefined => {
  if (value === undefined) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
};

/** Hot path (~750 rows per symbol): index access and plain comparisons, no iterators or intermediate arrays. */
export function parseCandle(item: unknown): Candle | null {
  if (!Array.isArray(item) || item.length < 7) return null;
  const openTime = Number(item[0]);
  const open = Number(item[1]);
  const high = Number(item[2]);
  const low = Number(item[3]);
  const close = Number(item[4]);
  const volume = Number(item[5]);
  const closeTime = Number(item[6]);
  if (!(Number.isFinite(openTime) && Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low)
    && Number.isFinite(close) && Number.isFinite(volume) && Number.isFinite(closeTime))) return null;
  if (openTime < 0 || closeTime <= openTime) return null;
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0) return null;
  if (high < open || high < close || low > open || low > close) return null;
  const parsed: Candle = { openTime, open, high, low, close, volume, closeTime };
  const quote = optionalAmount(item[7]);
  const count = optionalAmount(item[8]);
  const takerBuy = optionalAmount(item[9]);
  if (quote !== undefined) parsed.quoteVolume = quote;
  if (count !== undefined) parsed.trades = count;
  if (takerBuy !== undefined) parsed.takerBuyVolume = takerBuy;
  return parsed;
}

/**
 * Keep only completed, strictly increasing, de-duplicated candles. Rows whose close time is not in
 * the past are open candles and are dropped. Gaps are kept explicit (no synthetic candles).
 */
export function sanitizeCandles(candles: Candle[], now = Date.now()): { candles: Candle[]; duplicates: number; outOfOrder: number; open: number } {
  let duplicates = 0;
  let outOfOrder = 0;
  let open = 0;
  const result: Candle[] = [];
  for (const candle of candles) {
    if (candle.closeTime >= now) { open++; continue; }
    const previous = result.at(-1);
    if (previous && candle.openTime === previous.openTime) { duplicates++; continue; }
    if (previous && candle.openTime < previous.openTime) { outOfOrder++; continue; }
    result.push(candle);
  }
  return { candles: result, duplicates, outOfOrder, open };
}

export const INTERVAL_MS: Record<KlineInterval, number> = { "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000 };

/** Count missing intervals between consecutive candles. */
export function countGaps(candles: Candle[], interval: KlineInterval): number {
  let gaps = 0;
  for (let index = 1; index < candles.length; index++) {
    const steps = Math.round((candles[index].openTime - candles[index - 1].openTime) / INTERVAL_MS[interval]);
    if (steps > 1) gaps += steps - 1;
  }
  return gaps;
}

export async function getKlines(symbol: string, interval: KlineInterval, limit = KLINES_LIMIT, fetcher: Fetcher = fetch): Promise<Candle[]> {
  if (!isUsdtSymbol(symbol)) throw new Error(`Invalid symbol ${symbol}`);
  const requested = Math.min(1_000, Math.max(1, limit + 1));
  const payload = await fetchJson(`${BASE_URL}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${requested}`, {
    source: `Binance ${symbol} ${interval} klines`,
    timeoutMs: 6_000,
    retries: 1,
    fetcher,
  });
  if (!Array.isArray(payload)) throw new Error(`Binance ${symbol} ${interval} kline payload was not an array`);
  const parsed = sanitizeCandles(payload.map(parseCandle).filter((candle): candle is Candle => candle !== null)).candles;
  if (parsed.length === 0) throw new Error(`Binance returned no completed ${interval} candles for ${symbol}`);
  return parsed.slice(-limit);
}

export async function getMultiTimeframeKlines(symbol: string, fetcher: Fetcher = fetch) {
  const [m15, h1, h4] = await Promise.all([
    getKlines(symbol, "15m", KLINES_LIMIT, fetcher),
    getKlines(symbol, "1h", KLINES_LIMIT, fetcher),
    getKlines(symbol, "4h", KLINES_LIMIT, fetcher),
  ]);
  return { m15, h1, h4, candlePolicy: "completed_only" as const };
}

function filterValue(filters: unknown, type: string, field: string): number | null {
  if (!Array.isArray(filters)) return null;
  const filter = filters.find((item) => item && typeof item === "object" && (item as Record<string, unknown>).filterType === type) as Record<string, unknown> | undefined;
  const value = Number(filter?.[field]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function parseSpotInstrument(row: unknown): Instrument | null {
  if (!row || typeof row !== "object") return null;
  const item = row as Record<string, unknown>;
  if (typeof item.symbol !== "string" || typeof item.baseAsset !== "string" || typeof item.quoteAsset !== "string" || typeof item.status !== "string") return null;
  return {
    exchange: "BINANCE",
    marketType: "SPOT",
    symbol: item.symbol,
    nativeSymbol: item.symbol,
    baseAsset: item.baseAsset,
    quoteAsset: item.quoteAsset,
    settleAsset: null,
    status: item.status,
    contractType: null,
    tickSize: filterValue(item.filters, "PRICE_FILTER", "tickSize"),
    stepSize: filterValue(item.filters, "LOT_SIZE", "stepSize"),
    minQty: filterValue(item.filters, "LOT_SIZE", "minQty"),
    minNotional: filterValue(item.filters, "NOTIONAL", "minNotional") ?? filterValue(item.filters, "MIN_NOTIONAL", "minNotional"),
    contractSize: null,
    listingTime: null,
    deliveryTime: null,
  };
}

/**
 * Load spot instrument metadata for the selected candidates only (the full exchangeInfo payload is ~6 MB).
 * Optional: on failure candidates are still scanned but marked with unknown status/filters.
 */
export async function getSpotInstruments(symbols: string[], fetcher: Fetcher = fetch): Promise<{ instruments: Map<string, Instrument>; health: SourceStatus }> {
  const startedAt = Date.now();
  if (symbols.length === 0) return { instruments: new Map(), health: { state: "not_configured", detail: "no candidates" } };
  try {
    const query = encodeURIComponent(JSON.stringify(symbols));
    const payload = await fetchJson(`${BASE_URL}/api/v3/exchangeInfo?symbols=${query}`, {
      source: "Binance spot exchangeInfo",
      timeoutMs: 6_000,
      retries: 1,
      fetcher,
    });
    const rows = payload && typeof payload === "object" ? (payload as Record<string, unknown>).symbols : null;
    if (!Array.isArray(rows)) throw new Error("exchangeInfo payload had no symbols array");
    const instruments = new Map<string, Instrument>();
    let malformed = 0;
    for (const row of rows) {
      const instrument = parseSpotInstrument(row);
      if (!instrument) { malformed++; continue; }
      instruments.set(instrument.symbol, instrument);
    }
    const missing = symbols.filter((symbol) => !instruments.has(symbol)).length;
    return {
      instruments,
      health: malformed || missing
        ? { state: "degraded", detail: `${malformed} malformed, ${missing} missing instrument rows`, latencyMs: Date.now() - startedAt }
        : { state: "ok", latencyMs: Date.now() - startedAt, lastSuccess: new Date().toISOString() },
    };
  } catch (error) {
    return { instruments: new Map(), health: { state: "failed", detail: errorMessage(error), errorCategory: errorCategory(error), latencyMs: Date.now() - startedAt } };
  }
}

export async function getScanCandidates(options: CandidateOptions = {}): Promise<ScanCandidate[]> {
  // Convenience wrapper retained for v5 callers.
  const overview = await getMarketOverview();
  return rankCandidates(overview.tickers, options);
}
