import { readFileSync } from "node:fs";
import { parseCandle, sanitizeCandles } from "@/lib/market/binance";
import type { Candle, MarketTicker } from "@/lib/market/types";
import type { Dataset, SymbolSeries } from "@/research/backtest/data";

export const DIR = "research/artifacts/bench";
export interface Tf { m15: Candle[]; h1: Candle[]; h4: Candle[] }
export interface Screen { capturedAt: number; tickers: MarketTicker[]; raw: Record<string, Record<"15m" | "1h" | "4h", string>> }

export const loadScreen = (): Screen => JSON.parse(readFileSync(`${DIR}/screen.json`, "utf8")) as Screen;
export const parsePayload = (text: string, now: number): Candle[] =>
  sanitizeCandles((JSON.parse(text) as unknown[]).map(parseCandle).filter((c): c is Candle => c !== null), now).candles.slice(-250);
export const parseSymbol = (raw: Screen["raw"][string], now: number): Tf => ({ m15: parsePayload(raw["15m"], now), h1: parsePayload(raw["1h"], now), h4: parsePayload(raw["4h"], now) });

export function loadHistory(marketType: Dataset["marketType"] = "SPOT"): Dataset {
  const raw = JSON.parse(readFileSync(`${DIR}/history.json`, "utf8")) as { start: number; end: number; history: Record<string, Record<string, Candle[]>> };
  const series = new Map<string, SymbolSeries>();
  // Fixed order: JSON key order depends on download timing.
  for (const symbol of Object.keys(raw.history).sort()) series.set(symbol, { symbol, instrument: null, m15: raw.history[symbol]["15m"], h1: raw.history[symbol]["1h"], h4: raw.history[symbol]["4h"], funding: [] });
  return { marketType, exchange: "BINANCE", start: raw.start, end: raw.end, series };
}

export const quantile = (values: number[], q: number) => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]; };
/** `warmup` untimed runs, then `runs` timed. First-ever call is reported separately as cold. */
export function measure(fn: () => unknown, runs = 9, warmup = 3) {
  const t0 = performance.now(); fn(); const cold = performance.now() - t0;
  for (let i = 1; i < warmup; i++) fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) { const t = performance.now(); fn(); times.push(performance.now() - t); }
  return { cold: +cold.toFixed(2), p50: +quantile(times, 0.5).toFixed(2), p95: +quantile(times, 0.95).toFixed(2) };
}
