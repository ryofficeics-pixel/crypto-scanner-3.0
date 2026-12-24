import { INTERVAL_MS, sanitizeCandles, STABLE_BASES } from "../binance";
import { errorCategory, errorMessage, fetchJson, type Fetcher } from "../http";
import type { Candle, Instrument, KlineInterval } from "../types";
import { excludedBase, finiteNumber, positiveNumber, type FundingPoint, type FuturesProvider, type FuturesTicker, type FuturesUniverse, type OpenInterestPoint } from "./types";

/**
 * Gate USDT-settled perpetual contracts (public endpoints, no API key).
 * Gate candle volume `v` is in contracts; base volume = v * quanto_multiplier; `sum` is quote volume.
 * History limit: Gate serves at most the most recent 10,000 points per interval.
 */
const BASE_URL = "https://api.gateio.ws/api/v4/futures/usdt";
const GATE_INTERVAL: Record<KlineInterval, string> = { "15m": "15m", "1h": "1h", "4h": "4h" };

export function parseGateContract(row: unknown): { instrument: Instrument | null; reason?: string; symbol: string } {
  if (!row || typeof row !== "object") return { instrument: null, reason: "malformed", symbol: "?" };
  const item = row as Record<string, unknown>;
  const name = typeof item.name === "string" ? item.name : "?";
  if (!/^[A-Z0-9]+_USDT$/.test(name)) return { instrument: null, reason: "not a USDT contract", symbol: name };
  if (item.status !== "trading") return { instrument: null, reason: `status ${String(item.status)}`, symbol: name };
  if (item.in_delisting === true) return { instrument: null, reason: "in delisting", symbol: name };
  if (item.is_pre_market === true) return { instrument: null, reason: "pre-market contract", symbol: name };
  if (item.type !== undefined && item.type !== "direct") return { instrument: null, reason: `contract type ${String(item.type)}`, symbol: name };
  // Crypto contracts have an empty contract_type; the others are stocks, indices, metals, forex and commodities.
  if (typeof item.contract_type === "string" && item.contract_type !== "") return { instrument: null, reason: `non-crypto contract (${item.contract_type})`, symbol: name };
  const base = name.replace(/_USDT$/, "");
  const excluded = excludedBase(base, STABLE_BASES);
  if (excluded) return { instrument: null, reason: excluded, symbol: name };
  const multiplier = positiveNumber(item.quanto_multiplier);
  if (multiplier === null) return { instrument: null, reason: "missing contract multiplier", symbol: name };
  const sizeMin = positiveNumber(item.order_size_min);
  const launch = positiveNumber(item.launch_time) ?? positiveNumber(item.create_time);
  return {
    symbol: name,
    instrument: {
      exchange: "GATE",
      marketType: "USDT_PERPETUAL",
      symbol: `${base}USDT`,
      nativeSymbol: name,
      baseAsset: base,
      quoteAsset: "USDT",
      settleAsset: "USDT",
      status: "TRADING",
      contractType: "PERPETUAL",
      tickSize: positiveNumber(item.order_price_round),
      stepSize: multiplier,
      minQty: sizeMin !== null ? sizeMin * multiplier : null,
      minNotional: null,
      contractSize: multiplier,
      listingTime: launch !== null ? launch * 1_000 : null,
      deliveryTime: null,
    },
  };
}

export function buildGateUniverse(contracts: unknown, tickers: unknown): Omit<FuturesUniverse, "health"> & { malformed: number } {
  if (!Array.isArray(contracts)) throw new Error("Gate contracts payload was not an array");
  if (!Array.isArray(tickers)) throw new Error("Gate futures tickers payload was not an array");
  const tickerRows = new Map<string, Record<string, unknown>>();
  for (const row of tickers) {
    if (row && typeof row === "object" && typeof (row as Record<string, unknown>).contract === "string") {
      const name = (row as Record<string, unknown>).contract as string;
      if (!tickerRows.has(name)) tickerRows.set(name, row as Record<string, unknown>);
    }
  }
  const excluded: FuturesUniverse["excluded"] = [];
  const result: FuturesTicker[] = [];
  let malformed = 0;
  for (const row of contracts) {
    const parsed = parseGateContract(row);
    if (!parsed.instrument) { if (parsed.reason === "malformed") malformed++; else excluded.push({ symbol: parsed.symbol, reason: parsed.reason ?? "excluded" }); continue; }
    const contract = row as Record<string, unknown>;
    const ticker = tickerRows.get(parsed.instrument.nativeSymbol);
    const lastPrice = positiveNumber(ticker?.last);
    const quoteVolume = finiteNumber(ticker?.volume_24h_quote) ?? finiteNumber(ticker?.volume_24h_settle);
    const change = finiteNumber(ticker?.change_percentage);
    if (lastPrice === null || quoteVolume === null || quoteVolume < 0 || change === null) {
      excluded.push({ symbol: parsed.symbol, reason: "no valid 24h ticker" });
      continue;
    }
    const intervalSeconds = positiveNumber(contract.funding_interval);
    const nextFunding = positiveNumber(contract.funding_next_apply);
    const snapshot = positiveNumber(ticker?.cur_time);
    result.push({
      instrument: parsed.instrument,
      lastPrice,
      markPrice: positiveNumber(ticker?.mark_price),
      indexPrice: positiveNumber(ticker?.index_price),
      fundingRate: finiteNumber(ticker?.funding_rate),
      nextFundingTime: nextFunding !== null ? nextFunding * 1_000 : null,
      fundingIntervalHours: intervalSeconds !== null ? intervalSeconds / 3_600 : null,
      quoteVolume24h: quoteVolume,
      priceChangePercent24h: change,
      bid: positiveNumber(ticker?.highest_bid),
      ask: positiveNumber(ticker?.lowest_ask),
      takerFeeRate: positiveNumber(contract.taker_fee_rate),
      makerFeeRate: finiteNumber(contract.maker_fee_rate),
      snapshotTime: snapshot,
    });
  }
  return { exchange: "GATE", tickers: result, excluded, malformed };
}

export function parseGateCandle(row: unknown, interval: KlineInterval, contractSize: number): Candle | null {
  if (!row || typeof row !== "object") return null;
  const item = row as Record<string, unknown>;
  const t = finiteNumber(item.t);
  const open = positiveNumber(item.o);
  const high = positiveNumber(item.h);
  const low = positiveNumber(item.l);
  const close = positiveNumber(item.c);
  const contracts = finiteNumber(item.v);
  const quote = finiteNumber(item.sum);
  if (t === null || open === null || high === null || low === null || close === null || contracts === null || contracts < 0) return null;
  if (high < Math.max(open, close) || low > Math.min(open, close)) return null;
  const openTime = t * 1_000;
  const candle: Candle = { openTime, open, high, low, close, volume: contracts * contractSize, closeTime: openTime + INTERVAL_MS[interval] - 1 };
  if (quote !== null && quote >= 0) candle.quoteVolume = quote;
  return candle;
}

async function candlesRequest(url: string, instrument: Instrument, interval: KlineInterval, source: string, fetcher: Fetcher): Promise<Candle[]> {
  const payload = await fetchJson(url, { source, timeoutMs: 8_000, retries: 1, fetcher });
  if (!Array.isArray(payload)) throw new Error(`Gate ${instrument.nativeSymbol} ${interval} payload was not an array`);
  return payload.map((row) => parseGateCandle(row, interval, instrument.contractSize ?? 1)).filter((item): item is Candle => item !== null);
}

export const gateUsdtProvider: FuturesProvider = {
  exchange: "GATE",
  label: "Gate USDT perpetual",
  async loadUniverse(fetcher: Fetcher = fetch): Promise<FuturesUniverse> {
    const startedAt = Date.now();
    try {
      const options = { timeoutMs: 8_000, retries: 1, fetcher };
      const [contracts, tickers] = await Promise.all([
        fetchJson(`${BASE_URL}/contracts`, { ...options, source: "GateFutures contracts" }),
        fetchJson(`${BASE_URL}/tickers`, { ...options, source: "GateFutures tickers" }),
      ]);
      const universe = buildGateUniverse(contracts, tickers);
      if (universe.tickers.length === 0) throw new Error("no tradable USDT perpetuals");
      return {
        exchange: "GATE",
        tickers: universe.tickers,
        excluded: universe.excluded,
        health: universe.malformed
          ? { state: "degraded", detail: `${universe.malformed} malformed contract rows`, latencyMs: Date.now() - startedAt, critical: true }
          : { state: "ok", latencyMs: Date.now() - startedAt, lastSuccess: new Date().toISOString(), critical: true },
      };
    } catch (error) {
      return {
        exchange: "GATE",
        tickers: [],
        excluded: [],
        health: { state: "failed", detail: errorMessage(error), errorCategory: errorCategory(error), latencyMs: Date.now() - startedAt, critical: true },
      };
    }
  },
  async getKlines(instrument: Instrument, interval: KlineInterval, limit: number, fetcher: Fetcher = fetch): Promise<Candle[]> {
    const url = `${BASE_URL}/candlesticks?contract=${instrument.nativeSymbol}&interval=${GATE_INTERVAL[interval]}&limit=${Math.min(2_000, limit + 1)}`;
    const candles = sanitizeCandles(await candlesRequest(url, instrument, interval, `GateFutures ${instrument.nativeSymbol} ${interval} klines`, fetcher)).candles;
    if (candles.length === 0) throw new Error(`Gate returned no completed ${interval} candles for ${instrument.nativeSymbol}`);
    return candles.slice(-limit);
  },
  async getOpenInterestHistory(instrument: Instrument, points: number, fetcher: Fetcher = fetch): Promise<OpenInterestPoint[]> {
    const payload = await fetchJson(`${BASE_URL}/contract_stats?contract=${instrument.nativeSymbol}&interval=1h&limit=${Math.min(100, points)}`, {
      source: `GateFutures ${instrument.nativeSymbol} open interest`, timeoutMs: 5_000, retries: 1, fetcher,
    });
    if (!Array.isArray(payload)) throw new Error("Gate contract stats payload was not an array");
    return payload
      .map((row) => ({ time: (finiteNumber((row as Record<string, unknown>)?.time) ?? NaN) * 1_000, openInterestValue: positiveNumber((row as Record<string, unknown>)?.open_interest_usd) ?? NaN }))
      .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.openInterestValue))
      .sort((a, b) => a.time - b.time);
  },
  async getFundingHistory(instrument: Instrument, start: number, end: number, fetcher: Fetcher = fetch): Promise<FundingPoint[]> {
    const points: FundingPoint[] = [];
    const window = 300 * 86_400_000;
    for (let from = start; from < end; from += window) {
      const to = Math.min(end, from + window);
      const payload = await fetchJson(`${BASE_URL}/funding_rate?contract=${instrument.nativeSymbol}&from=${Math.floor(from / 1_000)}&to=${Math.floor(to / 1_000)}&limit=1000`, {
        source: `GateFutures ${instrument.nativeSymbol} funding history`, timeoutMs: 10_000, retries: 1, fetcher,
      });
      if (!Array.isArray(payload)) throw new Error("Gate funding payload was not an array");
      for (const row of payload) {
        const t = finiteNumber((row as Record<string, unknown>)?.t);
        const r = finiteNumber((row as Record<string, unknown>)?.r);
        if (t !== null && r !== null) points.push({ time: t * 1_000, rate: r });
      }
    }
    return [...new Map(points.map((point) => [point.time, point])).values()].filter((point) => point.time >= start && point.time <= end).sort((a, b) => a.time - b.time);
  },
  async getHistoricalKlines(instrument: Instrument, interval: KlineInterval, start: number, end: number, fetcher: Fetcher = fetch): Promise<Candle[]> {
    const candles: Candle[] = [];
    const step = INTERVAL_MS[interval] * 1_000;
    for (let from = start; from < end; from += step) {
      const to = Math.min(end, from + step - 1);
      const url = `${BASE_URL}/candlesticks?contract=${instrument.nativeSymbol}&interval=${GATE_INTERVAL[interval]}&from=${Math.floor(from / 1_000)}&to=${Math.floor(to / 1_000)}`;
      candles.push(...await candlesRequest(url, instrument, interval, `GateFutures research ${instrument.nativeSymbol} ${interval}`, fetcher));
    }
    return sanitizeCandles(candles.filter((candle) => candle.closeTime <= end).sort((a, b) => a.openTime - b.openTime), end + 1).candles;
  },
};
