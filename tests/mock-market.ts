import { makeCandles } from "./helpers";
import { gateContracts, gateTickers } from "./fixtures/futures-payloads";

export interface MockOptions {
  /** Status code to return per host substring. */
  fail?: Record<string, number>;
  delayMs?: number;
  symbols?: number;
  /** Return malformed JSON for URLs containing this substring. */
  malformed?: string;
  /** Symbols listed only on Gate spot and Gate USDT perpetuals. */
  gateOnly?: string[];
}

const HOUR = 3_600_000;

function klines(intervalMs: number, now: number, seed: number) {
  const candles = makeCandles(251, 50 + seed, 0.0004, 0.012);
  const lastOpen = Math.floor(now / intervalMs) * intervalMs - intervalMs * 250;
  return candles.map((candle, index) => {
    const openTime = lastOpen + index * intervalMs;
    return [openTime, String(candle.open), String(candle.high), String(candle.low), String(candle.close), String(candle.volume), openTime + intervalMs - 1, String(candle.volume * candle.close), 100];
  });
}

/** Deterministic in-memory provider. Tracks in-flight requests to verify bounded concurrency. */
export function mockMarket(options: MockOptions = {}, now = Date.now()) {
  const stats = { requests: 0, inFlight: 0, maxInFlight: 0, byHost: {} as Record<string, number> };
  const count = options.symbols ?? 40;
  const symbols = Array.from({ length: count }, (_, i) => (i === 0 ? "BTCUSDT" : i === 1 ? "ETHUSDT" : `C${i}XUSDT`));
  // Symbols listed only on Gate (spot + perps), like real holdings that Binance does not list.
  const gateOnly = options.gateOnly ?? [];
  const fetcher = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    const host = new URL(url).host;
    stats.requests++;
    stats.byHost[host] = (stats.byHost[host] ?? 0) + 1;
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    try {
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      for (const [key, status] of Object.entries(options.fail ?? {})) if (url.includes(key)) return new Response("{}", { status });
      if (options.malformed && url.includes(options.malformed)) return new Response("not json", { status: 200 });
      const intervalMs = url.includes("interval=15m") ? 900_000 : url.includes("interval=4h") ? 4 * HOUR : url.includes("interval=1d") ? 24 * HOUR : HOUR;
      if (url.includes("/api/v3/ticker/24hr")) return Response.json(symbols.map((symbol, i) => ({ symbol, lastPrice: String(makeCandles(251, 50 + i, 0.0004, 0.012).at(-1)!.close), quoteVolume: String(5e8 / (i + 1)), priceChangePercent: String((i % 7) - 3) })));
      if (url.includes("/api/v3/ticker?")) return Response.json(symbols.map((symbol, i) => ({ symbol, priceChangePercent: String((i % 5) - 2) })));
      if (url.includes("/api/v3/exchangeInfo")) return Response.json({ symbols: symbols.map((symbol) => ({ symbol, status: "TRADING", baseAsset: symbol.replace("USDT", ""), quoteAsset: "USDT", filters: [] })) });
      if (url.includes("/api/v3/klines")) {
        const symbol = new URL(url).searchParams.get("symbol")!;
        return Response.json(klines(intervalMs, now, symbols.indexOf(symbol)));
      }
      if (url.includes("/spot/currency_pairs/")) {
        const pair = url.split("/spot/currency_pairs/")[1];
        return Response.json({ id: pair, base: pair.replace("_USDT", ""), quote: "USDT", fee: "0.2", trade_status: "tradable", precision: 6, amount_precision: 0, min_base_amount: "1", min_quote_amount: "3", buy_start: 1732978800 });
      }
      if (url.includes("/spot/tickers?currency_pair=")) {
        const pair = new URL(url).searchParams.get("currency_pair")!;
        const last = makeCandles(251, 90, 0.0004, 0.012).at(-1)!.close;
        return Response.json([{ currency_pair: pair, last: String(last), highest_bid: String(last * 0.999), lowest_ask: String(last * 1.001), quote_volume: "16000", change_percentage: "1.5" }]);
      }
      if (url.includes("/spot/candlesticks")) {
        return Response.json(klines(intervalMs, now, 40).map((row) => [String(Number(row[0]) / 1000), row[7], row[4], row[2], row[3], row[1], row[5], "true"]));
      }
      if (url.includes("api.gateio.ws/api/v4/spot/tickers")) return Response.json(symbols.map((symbol, i) => ({ currency_pair: symbol.replace("USDT", "_USDT"), last: String(makeCandles(251, 50 + i, 0.0004, 0.012).at(-1)!.close) })));
      if (url.includes("futures/usdt/contracts")) return Response.json([...gateContracts, ...[...symbols.slice(1), ...gateOnly].map((symbol) => ({ ...gateContracts[0], name: symbol.replace("USDT", "_USDT"), quanto_multiplier: "1" }))]);
      if (url.includes("futures/usdt/tickers")) return Response.json([...gateTickers, ...[...symbols.slice(1), ...gateOnly].map((symbol, i) => {
        const last = makeCandles(251, i < symbols.length - 1 ? 51 + i : 90, 0.0004, 0.012).at(-1)!.close;
        return { contract: symbol.replace("USDT", "_USDT"), last: String(last), mark_price: String(last), index_price: String(last), funding_rate: "0.0001", volume_24h_quote: String(4e8 / (i + 1)), change_percentage: "1" };
      })]);
      if (url.includes("futures/usdt/candlesticks")) {
        const contract = new URL(url).searchParams.get("contract")!.replace("_USDT", "USDT");
        return Response.json(klines(intervalMs, now, Math.max(0, symbols.indexOf(contract))).map((row) => ({ t: Number(row[0]) / 1000, o: row[1], h: row[2], l: row[3], c: row[4], v: Number(row[5]), sum: row[7] })));
      }
      if (url.includes("futures/usdt/contract_stats")) return Response.json(Array.from({ length: 25 }, (_, i) => ({ time: Math.floor((now - (25 - i) * HOUR) / 3_600_000) * 3_600, open_interest_usd: 1e6 + i * 1e4 })));
      if (url.includes("bapi/composite")) return Response.json({ data: { catalogs: [{ articles: [] }] } });
      if (url.includes("fapi.binance.com")) return new Response("{}", { status: 451 });
      return new Response("not found", { status: 404 });
    } finally {
      stats.inFlight--;
    }
  };
  return { fetcher, stats };
}
