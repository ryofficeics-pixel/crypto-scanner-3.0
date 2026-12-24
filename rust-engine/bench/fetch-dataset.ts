/**
 * Captures a real, public Binance spot snapshot for benchmarks (no API key). Output: research/artifacts/bench (gitignored).
 *   screen.json   raw kline payload strings per symbol (15m/1h/4h, 251 rows) exactly as returned
 *   history.json  ~200 days of parsed 15m/1h/4h candles for 10 majors (backtest workload)
 * Rate use: weight 2 per kline call, concurrency 6, paced below ~2,400 weight/min (limit 6,000).
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { getMarketOverview, INTERVAL_MS, parseCandle, sanitizeCandles } from "@/lib/market/binance";
import { fetchJson } from "@/lib/market/http";
import { mapWithConcurrency } from "@/lib/scan/concurrency";
import type { Candle, KlineInterval } from "@/lib/market/types";

const OUT = "research/artifacts/bench";
const TFS: KlineInterval[] = ["15m", "1h", "4h"];
const MAJORS = "BTCUSDT ETHUSDT SOLUSDT BNBUSDT XRPUSDT DOGEUSDT ADAUSDT LINKUSDT AVAXUSDT DOTUSDT".split(" ");
const BASE = "https://data-api.binance.vision/api/v3/klines";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function text(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const capturedAt = Date.now();
  const overview = await getMarketOverview();
  const symbols = overview.tickers.sort((a, b) => b.quoteVolume - a.quoteVolume).map((t) => t.symbol).filter((s) => /^[A-Z0-9]+$/.test(s));
  const jobs = symbols.flatMap((symbol) => TFS.map((tf) => ({ symbol, tf })));
  const raw: Record<string, Record<string, string>> = {};
  const settled = await mapWithConcurrency(jobs, 6, async ({ symbol, tf }) => {
    const [body] = await Promise.all([text(`${BASE}?symbol=${symbol}&interval=${tf}&limit=251`), sleep(300)]);
    (raw[symbol] ??= {})[tf] = body;
  });
  const complete = symbols.filter((s) => raw[s] && TFS.every((tf) => raw[s][tf]));
  const screen = JSON.stringify({ capturedAt, tickers: overview.tickers.filter((t) => complete.includes(t.symbol)), raw: Object.fromEntries(complete.map((s) => [s, raw[s]])) });
  writeFileSync(`${OUT}/screen.json`, screen);

  const end = Math.floor(capturedAt / INTERVAL_MS["4h"]) * INTERVAL_MS["4h"];
  const start = end - 200 * 86_400_000;
  const history: Record<string, Record<string, Candle[]>> = {};
  await mapWithConcurrency(MAJORS.flatMap((symbol) => TFS.map((tf) => ({ symbol, tf }))), 6, async ({ symbol, tf }) => {
    const rows: Candle[] = [];
    for (let cursor = start; cursor < end; cursor += 1000 * INTERVAL_MS[tf]) {
      const page = await fetchJson(`${BASE}?symbol=${symbol}&interval=${tf}&startTime=${cursor}&endTime=${Math.min(end, cursor + 1000 * INTERVAL_MS[tf]) - 1}&limit=1000`, { source: "bench", retries: 2, timeoutMs: 10_000 });
      rows.push(...(page as unknown[]).map(parseCandle).filter((c): c is Candle => c !== null));
    }
    (history[symbol] ??= {})[tf] = sanitizeCandles(rows, end + 1).candles;
  }).then((all) => { const bad = all.find((r) => r.status === "rejected"); if (bad) throw (bad as PromiseRejectedResult).reason; });
  const historyText = JSON.stringify({ start, end: end - 1, history });
  writeFileSync(`${OUT}/history.json`, historyText);
  const sha = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);
  const manifest = { capturedAt: new Date(capturedAt).toISOString(), symbols: complete.length, failedCalls: settled.filter((r) => r.status === "rejected").length, screenSha256: sha(screen), historySha256: sha(historyText), historyCandles: Object.values(history).flatMap((h) => Object.values(h)).reduce((n, c) => n + c.length, 0) };
  writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 2));
  console.log(manifest);
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
