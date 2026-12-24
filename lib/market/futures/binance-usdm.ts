import { INTERVAL_MS, parseCandle, sanitizeCandles, STABLE_BASES } from "../binance";
import { errorCategory, errorMessage, fetchJson, type Fetcher } from "../http";
import { isUsdtSymbol, type Candle, type Instrument, type KlineInterval } from "../types";
import { excludedBase, finiteNumber, positiveNumber, type FundingPoint, type FuturesProvider, type FuturesTicker, type FuturesUniverse, type OpenInterestPoint } from "./types";

/**
 * Binance USD-M perpetuals (public endpoints, no API key).
 * Note: fapi.binance.com returns HTTP 451 from restricted jurisdictions, including US-hosted
 * serverless regions. The provider then fails visibly and the scan may fall back to Gate.
 */
const BASE_URL = "https://fapi.binance.com";

function filterValue(filters: unknown, type: string, field: string): number | null {
  if (!Array.isArray(filters)) return null;
  const filter = filters.find((item) => item && typeof item === "object" && (item as Record<string, unknown>).filterType === type) as Record<string, unknown> | undefined;
  return positiveNumber(filter?.[field]);
}

export function parseBinanceFuturesInstrument(row: unknown): { instrument: Instrument | null; reason?: string; symbol: string } {
  if (!row || typeof row !== "object") return { instrument: null, reason: "malformed", symbol: "?" };
  const item = row as Record<string, unknown>;
  const symbol = typeof item.symbol === "string" ? item.symbol : "?";
  if (item.contractType !== "PERPETUAL") return { instrument: null, reason: `contract type ${String(item.contractType)}`, symbol };
  if (item.quoteAsset !== "USDT" || item.marginAsset !== "USDT") return { instrument: null, reason: "not USDT-settled", symbol };
  if (item.status !== "TRADING") return { instrument: null, reason: `status ${String(item.status)}`, symbol };
  if (typeof item.baseAsset !== "string") return { instrument: null, reason: "malformed", symbol };
  if (!isUsdtSymbol(`${item.baseAsset}USDT`)) return { instrument: null, reason: "unsupported symbol characters", symbol };
  const excluded = excludedBase(item.baseAsset, STABLE_BASES);
  if (excluded) return { instrument: null, reason: excluded, symbol };
  return {
    symbol,
    instrument: {
      exchange: "BINANCE",
      marketType: "USDT_PERPETUAL",
      symbol: `${item.baseAsset}USDT`,
      nativeSymbol: symbol,
      baseAsset: item.baseAsset,
      quoteAsset: "USDT",
      settleAsset: "USDT",
      status: "TRADING",
      contractType: "PERPETUAL",
      tickSize: filterValue(item.filters, "PRICE_FILTER", "tickSize"),
      stepSize: filterValue(item.filters, "LOT_SIZE", "stepSize"),
      minQty: filterValue(item.filters, "LOT_SIZE", "minQty"),
      minNotional: filterValue(item.filters, "MIN_NOTIONAL", "notional"),
      contractSize: 1,
      listingTime: positiveNumber(item.onboardDate),
      deliveryTime: null,
    },
  };
}

function rowsBySymbol(payload: unknown, label: string): Map<string, Record<string, unknown>> {
  if (!Array.isArray(payload)) throw new Error(`${label} payload was not an array`);
  const map = new Map<string, Record<string, unknown>>();
  for (const row of payload) {
    if (row && typeof row === "object" && typeof (row as Record<string, unknown>).symbol === "string") {
      const symbol = (row as Record<string, unknown>).symbol as string;
      if (!map.has(symbol)) map.set(symbol, row as Record<string, unknown>);
    }
  }
  return map;
}

const HOUR = 3_600_000;
/** `/fapi/v1/fundingInfo` lists only contracts whose funding terms were adjusted; every other contract settles every 8h. */
const DEFAULT_FUNDING_HOURS = 8;

/**
 * Settlement interval of one contract, or null (funding evidence missing) when it is unknown or
 * contradicted by the next settlement time. Settlements fall on UTC multiples of the interval.
 */
function fundingInterval(row: Record<string, unknown> | undefined, nextFundingTime: number | null): number | null {
  const hours = row ? positiveNumber(row.fundingIntervalHours) : DEFAULT_FUNDING_HOURS;
  if (hours === null) return null;
  if (nextFundingTime !== null && Math.round(nextFundingTime / 60_000) * 60_000 % (hours * HOUR) !== 0) return null;
  return hours;
}

/** `fundingInfo` null = request failed: every interval is then unknown, never assumed. */
export function buildBinanceUniverse(exchangeInfo: unknown, tickers: unknown, premium: unknown, fundingInfo: unknown): Omit<FuturesUniverse, "health"> & { malformed: number } {
  const symbols = exchangeInfo && typeof exchangeInfo === "object" ? (exchangeInfo as Record<string, unknown>).symbols : null;
  if (!Array.isArray(symbols)) throw new Error("futures exchangeInfo had no symbols array");
  const tickerRows = rowsBySymbol(tickers, "futures 24h ticker");
  const premiumRows = rowsBySymbol(premium, "futures premium index");
  const fundingRows = Array.isArray(fundingInfo) ? rowsBySymbol(fundingInfo, "futures funding info") : null;
  const excluded: FuturesUniverse["excluded"] = [];
  const result: FuturesTicker[] = [];
  let malformed = 0;
  for (const row of symbols) {
    const parsed = parseBinanceFuturesInstrument(row);
    if (!parsed.instrument) { if (parsed.reason !== "malformed") excluded.push({ symbol: parsed.symbol, reason: parsed.reason ?? "excluded" }); else malformed++; continue; }
    const ticker = tickerRows.get(parsed.instrument.nativeSymbol);
    const prem = premiumRows.get(parsed.instrument.nativeSymbol);
    const lastPrice = positiveNumber(ticker?.lastPrice);
    const quoteVolume = finiteNumber(ticker?.quoteVolume);
    const change = finiteNumber(ticker?.priceChangePercent);
    if (lastPrice === null || quoteVolume === null || quoteVolume < 0 || change === null) {
      excluded.push({ symbol: parsed.symbol, reason: "no valid 24h ticker" });
      continue;
    }
    const funding = finiteNumber(prem?.lastFundingRate);
    const nextFundingTime = positiveNumber(prem?.nextFundingTime);
    result.push({
      instrument: parsed.instrument,
      lastPrice,
      markPrice: positiveNumber(prem?.markPrice),
      indexPrice: positiveNumber(prem?.indexPrice),
      fundingRate: funding,
      nextFundingTime,
      fundingIntervalHours: fundingRows ? fundingInterval(fundingRows.get(parsed.instrument.nativeSymbol), nextFundingTime) : null,
      quoteVolume24h: quoteVolume,
      priceChangePercent24h: change,
      bid: null,
      ask: null,
      takerFeeRate: 0.0005,
      makerFeeRate: 0.0002,
      snapshotTime: positiveNumber(prem?.time),
    });
  }
  return { exchange: "BINANCE", tickers: result, excluded, malformed };
}

export const binanceUsdmProvider: FuturesProvider = {
  exchange: "BINANCE",
  label: "Binance USD-M",
  async loadUniverse(fetcher: Fetcher = fetch): Promise<FuturesUniverse> {
    const startedAt = Date.now();
    try {
      const options = { timeoutMs: 6_000, retries: 1, fetcher };
      const [info, tickers, premium, fundingInfo] = await Promise.all([
        fetchJson(`${BASE_URL}/fapi/v1/exchangeInfo`, { ...options, source: "BinanceFutures exchangeInfo" }),
        fetchJson(`${BASE_URL}/fapi/v1/ticker/24hr`, { ...options, source: "BinanceFutures 24h tickers" }),
        fetchJson(`${BASE_URL}/fapi/v1/premiumIndex`, { ...options, source: "BinanceFutures premium index" }),
        // Optional: without it perps are still scanned, with funding evidence marked missing.
        fetchJson(`${BASE_URL}/fapi/v1/fundingInfo`, { ...options, source: "BinanceFutures funding info" }).catch(() => null),
      ]);
      const universe = buildBinanceUniverse(info, tickers, premium, fundingInfo);
      if (universe.tickers.length === 0) throw new Error("no tradable USDT perpetuals");
      const issues = [
        ...(universe.malformed ? [`${universe.malformed} malformed contract rows`] : []),
        ...(Array.isArray(fundingInfo) ? [] : ["funding intervals unavailable: funding evidence missing"]),
      ];
      return {
        exchange: "BINANCE",
        tickers: universe.tickers,
        excluded: universe.excluded,
        health: issues.length
          ? { state: "degraded", detail: issues.join("; "), latencyMs: Date.now() - startedAt, critical: true }
          : { state: "ok", latencyMs: Date.now() - startedAt, lastSuccess: new Date().toISOString(), critical: true },
      };
    } catch (error) {
      return {
        exchange: "BINANCE",
        tickers: [],
        excluded: [],
        health: { state: "failed", detail: errorMessage(error), errorCategory: errorCategory(error), latencyMs: Date.now() - startedAt, critical: true },
      };
    }
  },
  async getKlines(instrument: Instrument, interval: KlineInterval, limit: number, fetcher: Fetcher = fetch): Promise<Candle[]> {
    const payload = await fetchJson(`${BASE_URL}/fapi/v1/klines?symbol=${instrument.nativeSymbol}&interval=${interval}&limit=${Math.min(1_000, limit + 1)}`, {
      source: `BinanceFutures ${instrument.nativeSymbol} ${interval} klines`, timeoutMs: 6_000, retries: 1, fetcher,
    });
    if (!Array.isArray(payload)) throw new Error(`Binance futures ${instrument.nativeSymbol} ${interval} payload was not an array`);
    const candles = sanitizeCandles(payload.map(parseCandle).filter((item): item is Candle => item !== null)).candles;
    if (candles.length === 0) throw new Error(`Binance futures returned no completed ${interval} candles for ${instrument.nativeSymbol}`);
    return candles.slice(-limit);
  },
  async getOpenInterestHistory(instrument: Instrument, points: number, fetcher: Fetcher = fetch): Promise<OpenInterestPoint[]> {
    const payload = await fetchJson(`${BASE_URL}/futures/data/openInterestHist?symbol=${instrument.nativeSymbol}&period=1h&limit=${Math.min(500, points)}`, {
      source: `BinanceFutures ${instrument.nativeSymbol} open interest`, timeoutMs: 5_000, retries: 1, fetcher,
    });
    if (!Array.isArray(payload)) throw new Error("open interest payload was not an array");
    return payload
      .map((row) => ({ time: finiteNumber((row as Record<string, unknown>)?.timestamp) ?? NaN, openInterestValue: positiveNumber((row as Record<string, unknown>)?.sumOpenInterestValue) ?? NaN }))
      .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.openInterestValue))
      .sort((a, b) => a.time - b.time);
  },
  async getFundingHistory(instrument: Instrument, start: number, end: number, fetcher: Fetcher = fetch): Promise<FundingPoint[]> {
    const points: FundingPoint[] = [];
    let cursor = start;
    while (cursor < end) {
      const payload = await fetchJson(`${BASE_URL}/fapi/v1/fundingRate?symbol=${instrument.nativeSymbol}&startTime=${cursor}&endTime=${end}&limit=1000`, {
        source: `BinanceFutures ${instrument.nativeSymbol} funding history`, timeoutMs: 10_000, retries: 1, fetcher,
      });
      if (!Array.isArray(payload) || payload.length === 0) break;
      const page = payload
        .map((row) => ({ time: finiteNumber((row as Record<string, unknown>)?.fundingTime) ?? NaN, rate: finiteNumber((row as Record<string, unknown>)?.fundingRate) ?? NaN }))
        .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.rate));
      points.push(...page);
      const next = (page.at(-1)?.time ?? cursor) + 1;
      if (next <= cursor || payload.length < 1000) break;
      cursor = next;
    }
    return [...new Map(points.map((point) => [point.time, point])).values()].sort((a, b) => a.time - b.time);
  },
  async getHistoricalKlines(instrument: Instrument, interval: KlineInterval, start: number, end: number, fetcher: Fetcher = fetch): Promise<Candle[]> {
    const candles: Candle[] = [];
    let cursor = start;
    while (cursor < end) {
      const payload = await fetchJson(`${BASE_URL}/fapi/v1/klines?symbol=${instrument.nativeSymbol}&interval=${interval}&startTime=${cursor}&endTime=${end}&limit=1000`, {
        source: `BinanceFutures research ${instrument.nativeSymbol} ${interval}`, timeoutMs: 10_000, retries: 1, fetcher,
      });
      if (!Array.isArray(payload) || payload.length === 0) break;
      const page = payload.map(parseCandle).filter((item): item is Candle => item !== null && item.closeTime <= end);
      if (page.length === 0) break;
      candles.push(...page);
      const next = page.at(-1)!.openTime + INTERVAL_MS[interval];
      if (next <= cursor || payload.length < 1000) break;
      cursor = next;
    }
    return sanitizeCandles(candles.sort((a, b) => a.openTime - b.openTime), end + 1).candles;
  },
};
