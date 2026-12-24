/**
 * TypeScript side of the comparison: `bench.ts` measures the checked-out engine, `bench.ts wasm` the WASM build.
 * Same data, same order and same run counts as src/bin/bench.rs. Copy this folder into a worktree of 6.9.1 for the old baseline.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { computeIndicators } from "@/lib/indicators";
import { computeMarketContext, scanPerpetual } from "@/lib/scoring";
import { rankCandidates } from "@/lib/market/candidates";
import { generateDecisions, simulateDecisions, type RunnerConfig } from "@/research/backtest/runner";
import { DEFAULT_FUTURES_SIMULATION_CONFIG, DEFAULT_SIMULATION_CONFIG } from "@/research/backtest/simulator";
import { DIR, loadHistory, loadScreen, parseSymbol, quantile } from "./common";

const status = (key: string) => Number(readFileSync("/proc/self/status", "utf8").match(new RegExp(`${key}:\\s+(\\d+)`))![1]);
function measure(name: string, n: number, runs: number, fn: () => unknown) {
  (globalThis as { gc?: () => void }).gc?.();
  try { writeFileSync("/proc/self/clear_refs", "5"); } catch { /* peak then includes setup */ }
  const before = status("VmRSS");
  const cpu = process.cpuUsage();
  const t0 = performance.now(); fn(); const cold = performance.now() - t0;
  fn(); fn();
  const ms = Array.from({ length: runs }, () => { const t = performance.now(); fn(); return performance.now() - t; });
  const wall = performance.now() - t0, used = process.cpuUsage(cpu);
  console.log(JSON.stringify({ name, n, cold: +cold.toFixed(3), p50: +quantile(ms, 0.5).toFixed(3), p95: +quantile(ms, 0.95).toFixed(3), peakExtraMB: +((status("VmHWM") - before) / 1024).toFixed(1), cpuPct: Math.round((used.user + used.system) / 10 / wall) }));
}

async function main() {
const screen = loadScreen();
const { raw, tickers, capturedAt: now } = screen;
const at = (i: number) => tickers[i % tickers.length];
const parsed = tickers.map((t) => parseSymbol(raw[t.symbol], now));
const btc = parseSymbol(raw.BTCUSDT, now);
if (process.argv[2] === "wasm") {
  const { Engine, WASM_PATH } = await import("./wasm");
  const { gzipSync, brotliCompressSync } = await import("node:zlib");
  const bytes = readFileSync(WASM_PATH);
  const t = performance.now();
  const engine = new Engine(bytes);
  console.log(JSON.stringify({ name: "wasm-init", ms: +(performance.now() - t).toFixed(2), bytes: bytes.length, gzip: gzipSync(bytes).length, brotli: brotliCompressSync(bytes).length }));
  const long = engine.context(btc, false), short = engine.context(btc, true);
  const params = (i: number) => ({ price: at(i).lastPrice, now, funding: 0, long, short, gate: 0, lsr: 6, perp: true });
  const load3 = (i: number) => { const r = raw[at(i).symbol]; return [engine.parse(0, r["15m"], now), engine.parse(1, r["1h"], now), engine.parse(2, r["4h"], now)]; };
  measure("parse", 500, 9, () => { for (let i = 0; i < 500; i++) load3(i); });
  measure("indicators", 500, 9, () => { for (let i = 0; i < 500; i++) for (const c of [parsed[i].m15, parsed[i].h1, parsed[i].h4]) engine.snapshot(0, engine.load(0, c)); });
  measure("copy-only", 500, 9, () => { for (let i = 0; i < 500; i++) for (const c of [parsed[i].m15, parsed[i].h1, parsed[i].h4]) engine.load(0, c); });
  for (const n of [50, 100, 500, 1000, 3000]) measure("screen", n, 9, () => { for (let i = 0; i < n; i++) engine.scanLoaded(load3(i), params(i)); });
  console.log(JSON.stringify({ name: "wasm-memory", MB: engine.memoryBytes / 2 ** 20 }));
  return;
}
const contexts = { LONG: computeMarketContext(btc), SHORT: computeMarketContext(btc, "SHORT") };
const scan = (i: number, c: (typeof parsed)[number]) => scanPerpetual(at(i).symbol, c, { priceChangePercent: 0, quoteVolume: at(i).quoteVolume, livePrice: at(i).lastPrice }, { contexts, now });
measure("parse", 500, 9, () => { for (let i = 0; i < 500; i++) parseSymbol(raw[at(i).symbol], now); });
measure("indicators", 500, 9, () => { for (let i = 0; i < 500; i++) { computeIndicators(parsed[i].m15); computeIndicators(parsed[i].h1); computeIndicators(parsed[i].h4); } });
const old = process.argv[2] === "old"; // the 6.9.1 engine needs minutes for the largest workloads: fewer repeats
for (const n of [50, 100, 500, 1000, 3000]) measure("screen", n, old && n >= 1000 ? 1 : old ? 3 : 9, () => { for (let i = 0; i < n; i++) scan(i, parseSymbol(raw[at(i).symbol], now)); });
const many = Array.from({ length: 3000 }, (_, i) => (i < tickers.length ? tickers[i] : { ...at(i), symbol: `${i}${at(i).symbol}` }));
measure("rank", 3000, 25, () => rankCandidates(many, { deepScanCount: 100, explorationSlots: 3, seed: "bench" }));

if (existsSync(`${DIR}/stream.json`)) {
  const { messages } = JSON.parse(readFileSync(`${DIR}/stream.json`, "utf8")) as { messages: string[] };
  // Same rules as src/stream.rs: validate, order, de-duplicate, bounded queue.
  const pass = () => {
    const latest = new Map<string, { e: number; t: number; x: boolean }>();
    const closed: unknown[] = [];
    for (const m of messages) {
      const { data: d } = JSON.parse(m) as { data: { E: number; s: string; k: Record<string, never> & { t: number; T: number; x: boolean } } };
      const k = d.k;
      const c = { openTime: k.t, open: Number(k.o), high: Number(k.h), low: Number(k.l), close: Number(k.c), volume: Number(k.v), closeTime: k.T, quoteVolume: Number(k.q) };
      if (!(c.open > 0 && c.low > 0 && c.close > 0 && c.volume >= 0 && Number.isFinite(c.high) && c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close))) continue;
      const p = latest.get(d.s);
      if (p && (d.E <= p.e || c.openTime < p.t || (c.openTime === p.t && p.x))) continue;
      latest.set(d.s, { e: d.E, t: c.openTime, x: k.x });
      if (k.x) { if (closed.length === 1000) closed.shift(); closed.push(c); }
    }
    return latest.size;
  };
  measure("stream", messages.length * 100, 9, () => { for (let i = 0; i < 100; i++) pass(); });
}

const config: RunnerConfig = { stepHours: 12, warmupDays: 45, deepScanCount: 25, portfolio: { initialEquity: 10_000, riskPerTrade: 0.01, maxConcurrentPositions: 4 }, seed: "bench", ablations: [], splits: { train: 0.6, validation: 0.8 }, folds: 4, rules: { btcRegimeGate: false } };
const trades: unknown[] = [];
const outcome: Record<string, string> = { FILLED_WIN: "Win", FILLED_LOSS: "Loss", FILLED_TIMEOUT: "Timeout", UNFILLED: "Unfilled", INVALIDATED_BEFORE_FILL: "InvalidatedBeforeFill" };
for (const market of ["SPOT", "USDT_PERPETUAL"] as const) {
  const dataset = loadHistory(market);
  const sim = market === "SPOT" ? DEFAULT_SIMULATION_CONFIG : DEFAULT_FUTURES_SIMULATION_CONFIG;
  const go = () => simulateDecisions(dataset, generateDecisions(dataset, config), sim);
  if (old) { const t = performance.now(); go(); console.log(JSON.stringify({ name: market === "SPOT" ? "backtest-spot" : "backtest-perp", n: 1, single: Math.round(performance.now() - t) })); continue; }
  measure(market === "SPOT" ? "backtest-spot" : "backtest-perp", 1, 5, go);
  trades.push(...go().sort((a, b) => a.signalTime - b.signalTime || (a.symbol < b.symbol ? -1 : 1)).map((t) => [market !== "SPOT", t.signalTime, t.symbol, t.direction === "SHORT", t.qualityScore, t.entry, t.stopLoss, t.target, outcome[t.outcome], t.netReturnPct]));
}
if (!old && existsSync(`${DIR}/native.json`)) {
  const native = JSON.parse(readFileSync(`${DIR}/native.json`, "utf8")) as { trades: unknown[]; ranking: unknown[]; results: unknown[] };
  const ranking = rankCandidates(tickers, { deepScanCount: 100, explorationSlots: 3, seed: "bench" }).map((c) => [c.symbol, c.discoveryScore]);
  const order = { S: 0, A: 1, B: 2, NONE: 3 };
  const results = tickers.map((_, i) => scan(i, parsed[i])).filter((r) => r !== null)
    .sort((a, b) => order[a.tier] - order[b.tier] || b.setup.qualityScore - a.setup.qualityScore || a.symbol.localeCompare(b.symbol)).map((r) => [r.symbol, r.tier === "NONE" ? "None" : r.tier, r.setup.qualityScore]);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const parity = { trades: [trades.length, native.trades.length, same(trades, native.trades)], ranking: [ranking.length, same(ranking, native.ranking)], results: [results.length, same(results, native.results)] };
  console.log(JSON.stringify({ name: "native-parity", ...parity }));
  if (!parity.trades[2] || !parity.ranking[1] || !parity.results[1]) { const i = trades.findIndex((t, k) => !same(t, native.trades[k])); console.log(trades[i], native.trades[i]); process.exitCode = 1; }
}
}
main();
