/** Loads Binance bulk 15m data (see rules-experiment.ts) into a research Dataset; 1h/4h aggregated from complete 15m buckets. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Candle, Instrument } from "@/lib/market/types";
import type { Dataset, SymbolSeries } from "../backtest/data";

export const SYMBOLS = "BTCUSDT ETHUSDT SOLUSDT BNBUSDT XRPUSDT DOGEUSDT ADAUSDT LINKUSDT AVAXUSDT DOTUSDT".split(" ");
const M15 = 15 * 60_000;


function aggregate(m15: Candle[], bars: number): Candle[] {
  const out: Candle[] = [];
  const span = bars * M15;
  for (let i = 0; i < m15.length;) {
    const bucket = Math.floor(m15[i].openTime / span) * span;
    let j = i;
    while (j < m15.length && m15[j].openTime < bucket + span) j++;
    const group = m15.slice(i, j);
    if (group.length === bars && group.every((c, k) => c.openTime === bucket + k * M15)) {
      out.push({
        openTime: bucket, open: group[0].open, close: group.at(-1)!.close,
        high: Math.max(...group.map((c) => c.high)), low: Math.min(...group.map((c) => c.low)),
        volume: group.reduce((s, c) => s + c.volume, 0), quoteVolume: group.reduce((s, c) => s + (c.quoteVolume ?? 0), 0),
        closeTime: bucket + span - 1,
      });
    }
    i = j;
  }
  return out;
}

function instrument(symbol: string, perp: boolean): Instrument {
  return {
    exchange: "BINANCE", marketType: perp ? "USDT_PERPETUAL" : "SPOT", symbol, nativeSymbol: symbol, baseAsset: symbol.replace(/USDT$/, ""),
    quoteAsset: "USDT", settleAsset: perp ? "USDT" : null, status: "TRADING", contractType: perp ? "PERPETUAL" : null,
    tickSize: null, stepSize: null, minQty: null, minNotional: null, contractSize: null, listingTime: null, deliveryTime: null,
  };
}

export function load(rawDir: string, kind: "spot" | "perp"): Dataset {
  const series = new Map<string, SymbolSeries>();
  let start = Infinity, end = -Infinity;
  for (const symbol of SYMBOLS) {
    const raw = JSON.parse(readFileSync(resolve(rawDir, `${kind}-${symbol}.json`), "utf8")) as { m15: number[][]; funding: number[][] };
    const m15: Candle[] = raw.m15.map(([openTime, open, high, low, close, volume, closeTime, quoteVolume]) => ({ openTime, open, high, low, close, volume, closeTime, quoteVolume }))
      .filter((c) => [c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v) && v > 0) && c.high >= c.low);
    series.set(symbol, {
      symbol, instrument: kind === "perp" ? instrument(symbol, true) : null,
      m15, h1: aggregate(m15, 4), h4: aggregate(m15, 16),
      funding: raw.funding.map(([time, rate]) => ({ time, rate })).filter((f) => Number.isFinite(f.rate)),
    });
    start = Math.min(start, m15[0].openTime); end = Math.max(end, m15.at(-1)!.closeTime);
  }
  return { marketType: kind === "spot" ? "SPOT" : "USDT_PERPETUAL", exchange: "BINANCE", start, end, series };
}
