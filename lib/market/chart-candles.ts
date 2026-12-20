/**
 * Completed candles for the asset-detail chart. Reuses the scan's validated fetchers (same sanitising, completed candles only).
 * No synthetic data: errors propagate and the UI shows the failure.
 */
import { countGaps, getKlines } from "./binance";
import { getGateSpotKlines, toGatePair } from "./gate-spot";
import { binanceUsdmProvider } from "./futures/binance-usdm";
import { gateUsdtProvider, parseGateContract } from "./futures/gate-usdt";
import { fetchJson, MarketDataError, type Fetcher } from "./http";
import type { Candle, Instrument, KlineInterval } from "./types";
import { isUsdtSymbol } from "./types";

export type ChartMarket = "spot" | "futures";
export type ChartExchange = "BINANCE" | "GATE";
export const CHART_INTERVALS: KlineInterval[] = ["15m", "1h", "4h"];

export interface ChartRequest { symbol: string; market: ChartMarket; exchange: ChartExchange; interval: KlineInterval; limit: number }
export interface ChartCandles { symbol: string; market: ChartMarket; exchange: ChartExchange; interval: KlineInterval; candles: Array<[number, number, number, number, number, number]>; gaps: number; completedOnly: true; fetchedAt: string }

export function parseChartRequest(params: URLSearchParams): ChartRequest {
  const symbol = (params.get("symbol") ?? "").toUpperCase();
  const market = params.get("market");
  const exchange = (params.get("exchange") ?? "BINANCE").toUpperCase();
  const interval = params.get("interval") ?? "1h";
  const limit = Number(params.get("limit") ?? 200);
  if (!isUsdtSymbol(symbol)) throw new MarketDataError("Invalid symbol", "Chart", "validation");
  if (market !== "spot" && market !== "futures") throw new MarketDataError("market must be spot or futures", "Chart", "validation");
  if (exchange !== "BINANCE" && exchange !== "GATE") throw new MarketDataError("exchange must be BINANCE or GATE", "Chart", "validation");
  if (!CHART_INTERVALS.includes(interval as KlineInterval)) throw new MarketDataError("interval must be 15m, 1h or 4h", "Chart", "validation");
  if (!Number.isInteger(limit) || limit < 20 || limit > 500) throw new MarketDataError("limit must be 20-500", "Chart", "validation");
  return { symbol, market, exchange, interval: interval as KlineInterval, limit };
}

function binancePerpInstrument(symbol: string): Instrument {
  return { exchange: "BINANCE", marketType: "USDT_PERPETUAL", symbol, nativeSymbol: symbol, baseAsset: symbol.replace(/USDT$/, ""), quoteAsset: "USDT", settleAsset: "USDT", status: "TRADING", contractType: "PERPETUAL", tickSize: null, stepSize: null, minQty: null, minNotional: null, contractSize: 1, listingTime: null, deliveryTime: null };
}

export async function getChartCandles(request: ChartRequest, fetcher: Fetcher = fetch): Promise<ChartCandles> {
  const { symbol, market, exchange, interval, limit } = request;
  let candles: Candle[];
  if (market === "spot" && exchange === "BINANCE") candles = await getKlines(symbol, interval, limit, fetcher);
  else if (market === "spot") candles = await getGateSpotKlines(toGatePair(symbol), interval, limit, fetcher);
  else if (exchange === "BINANCE") candles = await binanceUsdmProvider.getKlines(binancePerpInstrument(symbol), interval, limit, fetcher);
  else {
    const contract = await fetchJson(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${toGatePair(symbol)}`, { source: "Gate contract", timeoutMs: 5_000, retries: 1, fetcher });
    const parsed = parseGateContract(contract);
    if (!parsed.instrument) throw new MarketDataError(`Gate contract ${symbol} unavailable: ${parsed.reason ?? "unknown"}`, "Chart", "validation");
    candles = await gateUsdtProvider.getKlines(parsed.instrument, interval, limit, fetcher);
  }
  if (candles.length === 0) throw new MarketDataError(`No completed ${interval} candles for ${symbol}`, "Chart", "validation");
  return {
    symbol, market, exchange, interval,
    candles: candles.map((c) => [c.openTime, c.open, c.high, c.low, c.close, c.volume]),
    gaps: countGaps(candles, interval),
    completedOnly: true,
    fetchedAt: new Date().toISOString(),
  };
}
