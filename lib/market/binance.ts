import { rankCandidates, type CandidateOptions } from "./candidates";
import { fetchJson, type Fetcher } from "./http";
import type { Candle, KlineInterval, MarketOverview, MarketTicker, ScanCandidate } from "./types";

const BASE_URL = "https://data-api.binance.vision";
const STABLES = new Set(["USDCUSDT", "FDUSDUSDT", "TUSDUSDT", "BUSDUSDT", "DAIUSDT", "USDPUSDT", "EURUSDT", "USDTUSDT"]);
const ROLLING_BATCH = 100;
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
  if (STABLES.has(symbol) || /(UP|DOWN|BULL|BEAR)USDT$/.test(symbol)) return null;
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

export async function getMarketOverview(fetcher: Fetcher = fetch): Promise<MarketOverview> {
  const payload = await fetchJson(`${BASE_URL}/api/v3/ticker/24hr`, {
    source: "Binance 24h tickers",
    timeoutMs: 6_000,
    retries: 1,
    fetcher,
  });
  if (!Array.isArray(payload)) throw new Error("Binance ticker payload was not an array");

  const bySymbol = new Map<string, Omit<MarketTicker, "shortTermChangePercent">>();
  let malformed = 0;
  let duplicates = 0;
  for (const item of payload) {
    if (!item || typeof item !== "object") { malformed++; continue; }
    const symbol = typeof (item as Record<string, unknown>).symbol === "string"
      ? (item as Record<string, unknown>).symbol as string
      : "";
    if (symbol && (!symbol.endsWith("USDT") || STABLES.has(symbol) || /(UP|DOWN|BULL|BEAR)USDT$/.test(symbol))) continue;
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

  const rolling = await getRollingChanges([...bySymbol.keys()], fetcher);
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

function parseCandle(item: unknown): Candle | null {
  if (!Array.isArray(item) || item.length < 7) return null;
  const [openTime, open, high, low, close, volume, closeTime] = item;
  const parsed: Candle = {
    openTime: Number(openTime),
    open: Number(open),
    high: Number(high),
    low: Number(low),
    close: Number(close),
    volume: Number(volume),
    closeTime: Number(closeTime),
  };
  const values = Object.values(parsed);
  if (values.some((value) => !Number.isFinite(value)) || parsed.openTime < 0 || parsed.closeTime <= parsed.openTime) return null;
  if (parsed.open <= 0 || parsed.high <= 0 || parsed.low <= 0 || parsed.close <= 0 || parsed.volume < 0) return null;
  if (parsed.high < Math.max(parsed.open, parsed.close) || parsed.low > Math.min(parsed.open, parsed.close) || parsed.low > parsed.high) return null;
  return parsed;
}

export async function getKlines(symbol: string, interval: KlineInterval, limit = KLINES_LIMIT): Promise<Candle[]> {
  if (!/^[A-Z0-9]{3,24}USDT$/.test(symbol)) throw new Error(`Invalid symbol ${symbol}`);
  const requested = Math.min(1_000, Math.max(1, limit + 1));
  const payload = await fetchJson(`${BASE_URL}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${requested}`, {
    source: `Binance ${symbol} ${interval} klines`,
    timeoutMs: 6_000,
    retries: 1,
  });
  if (!Array.isArray(payload)) throw new Error(`Binance ${symbol} ${interval} kline payload was not an array`);
  const now = Date.now();
  const parsed = payload.map(parseCandle).filter((candle): candle is Candle => candle !== null && candle.closeTime < now);
  if (parsed.length === 0) throw new Error(`Binance returned no completed ${interval} candles for ${symbol}`);
  return parsed.slice(-limit);
}

export async function getMultiTimeframeKlines(symbol: string) {
  const [m15, h1, h4] = await Promise.all([
    getKlines(symbol, "15m"),
    getKlines(symbol, "1h"),
    getKlines(symbol, "4h"),
  ]);
  return { m15, h1, h4, candlePolicy: "completed_only" as const };
}

export async function getScanCandidates(options: CandidateOptions = {}): Promise<ScanCandidate[]> {
  const overview = await getMarketOverview();
  return rankCandidates(overview.tickers, options);
}
