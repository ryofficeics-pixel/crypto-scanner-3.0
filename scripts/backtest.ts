import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Candle, KlineInterval } from "@/lib/market/types";
import { fetchJson } from "@/lib/market/http";
import { INTERVAL_MS, parseCandle, sanitizeCandles } from "@/lib/market/binance";
import { binanceUsdmProvider, gateUsdtProvider, type FuturesProvider } from "@/lib/market/futures";
import { SIGNAL_VERSION, type EvidenceFamilies } from "@/lib/scoring";
import type { BacktestMetrics } from "@/research/backtest/metrics";
import { runBacktest, type RunnerConfig } from "@/research/backtest/runner";
import type { Dataset, SymbolSeries } from "@/research/backtest/data";

function argument(name: string): string | undefined {
  const inline = process.argv.find((item) => item.startsWith(`--${name}=`));
  if (inline) return inline.split("=").slice(1).join("=");
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function numericArgument(name: string, fallback: number): number {
  const value = Number(argument(name) ?? fallback);
  return Number.isFinite(value) ? value : fallback;
}

const market = (argument("market") ?? "spot").toLowerCase() === "futures" ? "futures" : "spot";
const config = {
  market,
  provider: (argument("provider") ?? "gate").toLowerCase(),
  symbols: (argument("symbols") ?? "BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT").split(",").map((value) => value.trim().toUpperCase()).filter(Boolean),
  days: Math.max(60, numericArgument("days", 180)),
  stepHours: Math.max(1, numericArgument("stepHours", 12)),
  outputDir: resolve(argument("output") ?? "research/artifacts"),
  initialEquity: Math.max(100, numericArgument("equity", 10_000)),
  riskPerTrade: Math.min(0.05, Math.max(0.001, numericArgument("risk", 0.01))),
  maxConcurrentPositions: Math.max(1, numericArgument("maxPositions", 4)),
  seed: argument("seed") ?? "v6-deterministic",
  endTime: argument("end") ?? null,
  ablation: process.argv.includes("--ablation"),
};

async function fetchSpotHistory(symbol: string, interval: KlineInterval, startTime: number, endTime: number): Promise<Candle[]> {
  const candles: Candle[] = [];
  let cursor = startTime;
  while (cursor < endTime) {
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${endTime}&limit=1000`;
    const payload = await fetchJson(url, { source: `Binance research ${symbol} ${interval}`, timeoutMs: 10_000, retries: 2 });
    if (!Array.isArray(payload) || payload.length === 0) break;
    const page = payload.map(parseCandle).filter((candle): candle is Candle => candle !== null && candle.closeTime <= endTime);
    if (page.length === 0) throw new Error(`No valid ${interval} rows returned for ${symbol}`);
    candles.push(...page);
    const next = page.at(-1)!.openTime + INTERVAL_MS[interval];
    if (next <= cursor) throw new Error(`Pagination stalled for ${symbol} ${interval}`);
    cursor = next;
    if (payload.length < 1000) break;
  }
  return sanitizeCandles(candles.sort((a, b) => a.openTime - b.openTime), endTime + 1).candles;
}

function fmt(value: number | null | undefined, digits = 3): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "n/a" : value.toFixed(digits);
}

function row(name: string, m: BacktestMetrics): string {
  const ci = m.expectancyNetPctCI ? `[${fmt(m.expectancyNetPctCI.low)}, ${fmt(m.expectancyNetPctCI.high)}]` : "n/a";
  return `| ${name} | ${m.signals} | ${m.filled} | ${fmt(m.winRate * 100, 1)}% | ${fmt(m.expectancyNetPct)}% | ${ci} | ${fmt(m.expectancyNetR)} | ${fmt(m.profitFactor, 2)} | ${fmt(m.maximumDrawdownPct, 2)}% | ${fmt(m.totalReturnPct, 2)}% |`;
}

async function main() {
  const end = config.endTime ? Date.parse(config.endTime) : Date.now();
  if (!Number.isFinite(end)) throw new Error(`Invalid --end timestamp: ${config.endTime}`);
  const start = end - config.days * 86_400_000;
  const series = new Map<string, SymbolSeries>();
  let exchange = "BINANCE";
  console.log(`Downloading native 15m, 1h and 4h ${market} candles for ${config.symbols.length} symbols.`);

  if (market === "spot") {
    for (const symbol of config.symbols) {
      const [m15, h1, h4] = await Promise.all([fetchSpotHistory(symbol, "15m", start, end), fetchSpotHistory(symbol, "1h", start, end), fetchSpotHistory(symbol, "4h", start, end)]);
      if (m15.length && h1.length && h4.length) series.set(symbol, { symbol, instrument: null, m15, h1, h4, funding: [] });
      console.log(`${symbol}: ${m15.length} 15m, ${h1.length} 1h, ${h4.length} 4h candles.`);
    }
  } else {
    const provider: FuturesProvider = config.provider === "binance" ? binanceUsdmProvider : gateUsdtProvider;
    exchange = provider.exchange;
    const universe = await provider.loadUniverse();
    if (universe.health.state === "failed") throw new Error(`${provider.label} unavailable: ${universe.health.detail}`);
    for (const symbol of config.symbols) {
      const ticker = universe.tickers.find((item) => item.instrument.symbol === symbol);
      if (!ticker) { console.log(`${symbol}: no current ${provider.label} contract, skipped`); continue; }
      const [m15, h1, h4, funding] = await Promise.all([
        provider.getHistoricalKlines(ticker.instrument, "15m", start, end),
        provider.getHistoricalKlines(ticker.instrument, "1h", start, end),
        provider.getHistoricalKlines(ticker.instrument, "4h", start, end),
        provider.getFundingHistory(ticker.instrument, start, end),
      ]);
      if (m15.length && h1.length && h4.length) series.set(symbol, { symbol, instrument: ticker.instrument, m15, h1, h4, funding });
      console.log(`${symbol}: ${m15.length} 15m, ${h1.length} 1h, ${h4.length} 4h candles, ${funding.length} funding settlements.`);
    }
  }
  if (series.size === 0) throw new Error("No historical symbol data was available");

  const dataset: Dataset = { marketType: market === "spot" ? "SPOT" : "USDT_PERPETUAL", exchange, start, end, series };
  const runnerConfig: RunnerConfig = {
    stepHours: config.stepHours,
    warmupDays: 45,
    deepScanCount: 25,
    portfolio: { initialEquity: config.initialEquity, riskPerTrade: config.riskPerTrade, maxConcurrentPositions: config.maxConcurrentPositions, maxNotionalFraction: 1 },
    seed: config.seed,
    ablations: config.ablation ? ["structure", "trend", "momentum", "participation", "meanReversion", "derivatives", "marketContext"] as Array<keyof EvidenceFamilies> : [],
    splits: { train: 0.6, validation: 0.8 },
    folds: 4,
  };
  const report = runBacktest(dataset, runnerConfig);

  let gitCommit = "unknown";
  try { gitCommit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(); } catch { /* not a git checkout */ }
  const runId = createHash("sha256").update(JSON.stringify({ config, gitCommit, start, end, signalVersion: SIGNAL_VERSION })).digest("hex").slice(0, 16);
  const datasetChecksums = Object.fromEntries([...series].map(([symbol, data]) => [symbol, {
    m15: createHash("sha256").update(JSON.stringify(data.m15)).digest("hex"),
    h1: createHash("sha256").update(JSON.stringify(data.h1)).digest("hex"),
    h4: createHash("sha256").update(JSON.stringify(data.h4)).digest("hex"),
    funding: createHash("sha256").update(JSON.stringify(data.funding)).digest("hex"),
    gapsH1: data.h1.slice(1).filter((candle, index) => candle.openTime - data.h1[index].openTime > INTERVAL_MS["1h"]).length,
  }]));
  const artifact = {
    runId, gitCommit, signalVersion: SIGNAL_VERSION, generatedAt: new Date().toISOString(),
    datasetPeriod: { start: new Date(start).toISOString(), end: new Date(end).toISOString() },
    market, config, runnerConfig, datasetChecksums,
    ...report,
    trades: report.trades.map(({ marketContext, ...trade }) => ({ ...trade, riskMode: marketContext.riskMode })),
  };
  await mkdir(config.outputDir, { recursive: true });
  const stem = `${new Date().toISOString().slice(0, 10)}_${SIGNAL_VERSION}_${market}_${runId}`;
  await writeFile(resolve(config.outputDir, `${stem}.json`), `${JSON.stringify(artifact, (_, value) => (typeof value === "number" && !Number.isFinite(value) ? null : value), 2)}\n`);

  const p = report.production;
  const header = "| Variant | Signals | Filled | Win | Net exp/trade | 95% CI | Net R | PF | Max DD | Return |\n|---|---|---|---|---|---|---|---|---|---|";
  const md = [
    `# Crypto Scanner ${SIGNAL_VERSION} ${market} backtest ${runId}`,
    "",
    `- Commit: \`${gitCommit}\``,
    `- Exchange: ${exchange}; symbols: ${report.symbols.join(", ")}`,
    `- Period: ${new Date(start).toISOString()} to ${new Date(end).toISOString()} (signals from ${new Date(report.period.firstSignalTime).toISOString()})`,
    `- Step ${config.stepHours}h; fees ${report.simulation.entryFeeRate}/${report.simulation.exitFeeRate} per side; slippage ${report.simulation.slippageRate}`,
    p.metrics.sampleSizeWarning ? `- **${p.metrics.sampleSizeWarning}**` : "",
    "",
    "## Production signals",
    header,
    row("all", p.metrics),
    ...Object.entries(p.bySplit).map(([name, metrics]) => row(name, metrics)),
    ...p.folds.map((fold, index) => row(`fold ${index + 1} (${fold.start.slice(0, 10)})`, fold.metrics)),
    "",
    "## Stress",
    header,
    ...Object.entries(report.stress).map(([name, metrics]) => row(name, metrics)),
    "",
    "## Baselines",
    header,
    ...Object.entries(report.baselines).map(([name, value]) => ("signals" in value ? row(name, value) : `| ${name} | - | - | - | - | - | - | - | - | ${fmt(value.returnPct, 2)}% (${value.note}) |`)),
    ...(Object.keys(report.ablations).length ? ["", "## Ablations (one family removed, weights renormalized)", header, ...Object.entries(report.ablations).map(([name, metrics]) => row(name, metrics))] : []),
    "",
    "## Limitations",
    ...report.notes.map((note) => `- ${note}`),
    "",
    "Observed historical simulation only. Not a promise of future performance.",
    "",
  ].filter((line) => line !== undefined).join("\n");
  await writeFile(resolve(config.outputDir, `${stem}.md`), md);
  console.log(md);
  console.log(`Wrote ${stem}.json and ${stem}.md to ${config.outputDir}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
