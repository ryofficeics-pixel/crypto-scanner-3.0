import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Candle, KlineInterval, MarketTicker } from "@/lib/market/types";
import { fetchJson } from "@/lib/market/http";
import { rankCandidates } from "@/lib/market/candidates";
import { computeMarketContext, scanSymbol, SIGNAL_VERSION } from "@/lib/scoring";
import { breakdown, computeMetrics } from "@/research/backtest/metrics";
import { DEFAULT_SIMULATION_CONFIG, simulateLongTrade, simulatePortfolio, type SignalPlan, type SimulatedTrade } from "@/research/backtest/simulator";

interface BacktestConfig {
  symbols: string[];
  days: number;
  stepHours: number;
  outputDir: string;
  initialEquity: number;
  riskPerTrade: number;
  maxConcurrentPositions: number;
  seed: string;
  endTime: string | null;
}

interface SymbolData {
  m15: Candle[];
  h1: Candle[];
  h4: Candle[];
}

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

const config: BacktestConfig = {
  symbols: (argument("symbols") ?? "BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT").split(",").map((value) => value.trim().toUpperCase()).filter(Boolean),
  days: Math.max(60, numericArgument("days", 180)),
  stepHours: Math.max(1, numericArgument("stepHours", 12)),
  outputDir: resolve(argument("output") ?? "research/artifacts"),
  initialEquity: Math.max(100, numericArgument("equity", 10_000)),
  riskPerTrade: Math.min(0.05, Math.max(0.001, numericArgument("risk", 0.01))),
  maxConcurrentPositions: Math.max(1, numericArgument("maxPositions", 4)),
  seed: argument("seed") ?? "v5-deterministic",
  endTime: argument("end") ?? null,
};

function parseCandle(row: unknown): Candle | null {
  if (!Array.isArray(row) || row.length < 7) return null;
  const candle = { openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]), closeTime: Number(row[6]) };
  return Object.values(candle).every(Number.isFinite) && candle.open > 0 && candle.low > 0 && candle.high >= candle.low ? candle : null;
}

async function fetchHistory(symbol: string, interval: KlineInterval, startTime: number, endTime: number): Promise<Candle[]> {
  const candles: Candle[] = [];
  let cursor = startTime;
  while (cursor < endTime) {
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=${interval}&startTime=${cursor}&endTime=${endTime}&limit=1000`;
    const payload = await fetchJson(url, { source: `Binance research ${symbol} ${interval}`, timeoutMs: 10_000, retries: 1 });
    if (!Array.isArray(payload) || payload.length === 0) break;
    const page = payload.map(parseCandle).filter((candle): candle is Candle => candle !== null && candle.closeTime <= endTime);
    if (page.length === 0) throw new Error(`No valid ${interval} rows returned for ${symbol}`);
    candles.push(...page);
    const next = page.at(-1)!.openTime + 1;
    if (next <= cursor) throw new Error(`Pagination stalled for ${symbol} ${interval}`);
    cursor = next;
    if (payload.length < 1000) break;
  }
  return [...new Map(candles.map((candle) => [candle.openTime, candle])).values()].sort((a, b) => a.openTime - b.openTime);
}

function endIndex(candles: Candle[], time: number): number {
  let low = 0;
  let high = candles.length - 1;
  let answer = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (candles[middle].closeTime <= time) { answer = middle; low = middle + 1; } else high = middle - 1;
  }
  return answer;
}

function tickerAt(symbol: string, candles: Candle[]): MarketTicker | null {
  if (candles.length < 25) return null;
  const latest = candles.at(-1)!;
  const dayAgo = candles.at(-25)!;
  const hourAgo = candles.at(-2)!;
  return {
    symbol,
    lastPrice: latest.close,
    priceChangePercent: (latest.close - dayAgo.close) / dayAgo.close * 100,
    quoteVolume: candles.slice(-24).reduce((sum, candle) => sum + candle.close * candle.volume, 0),
    shortTermChangePercent: (latest.close - hourAgo.close) / hourAgo.close * 100,
  };
}

function splitFor(time: number, start: number, end: number): "TRAIN" | "VALIDATION" | "TEST" {
  const progress = (time - start) / Math.max(1, end - start);
  return progress < 0.6 ? "TRAIN" : progress < 0.8 ? "VALIDATION" : "TEST";
}

function roundObject(value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? Number(value.toFixed(6)) : null;
  if (Array.isArray(value)) return value.map(roundObject);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, roundObject(item)]));
  return value;
}

async function main() {
  const end = config.endTime ? Date.parse(config.endTime) : Date.now();
  if (!Number.isFinite(end)) throw new Error(`Invalid --end timestamp: ${config.endTime}`);
  const start = end - config.days * 86_400_000;
  const stores = new Map<string, SymbolData>();
  console.log(`Downloading native 15m, 1h, and 4h candles for ${config.symbols.length} symbols.`);
  for (const symbol of config.symbols) {
    const [m15, h1, h4] = await Promise.all([
      fetchHistory(symbol, "15m", start, end),
      fetchHistory(symbol, "1h", start, end),
      fetchHistory(symbol, "4h", start, end),
    ]);
    if (m15.length && h1.length && h4.length) stores.set(symbol, { m15, h1, h4 });
    console.log(`${symbol}: ${m15.length} 15m, ${h1.length} 1h, ${h4.length} 4h candles.`);
  }
  if (stores.size === 0) throw new Error("No historical symbol data was available");

  const trades: SimulatedTrade[] = [];
  const stepMs = config.stepHours * 3_600_000;
  const firstSignalTime = start + 45 * 86_400_000;
  for (let time = firstSignalTime; time <= end; time += stepMs) {
    const available: Array<{ ticker: MarketTicker; data: SymbolData; h1End: number; m15End: number; h4End: number }> = [];
    for (const [symbol, data] of stores) {
      const h1End = endIndex(data.h1, time);
      const m15End = endIndex(data.m15, time);
      const h4End = endIndex(data.h4, time);
      if (h1End < 249 || m15End < 249 || h4End < 49) continue;
      const ticker = tickerAt(symbol, data.h1.slice(0, h1End + 1));
      if (ticker) available.push({ ticker, data, h1End, m15End, h4End });
    }
    const selected = rankCandidates(available.map((item) => item.ticker), { deepScanCount: 25, explorationSlots: 0, seed: `${config.seed}:${time}` });
    const btc = available.find((item) => item.ticker.symbol === "BTCUSDT");
    const marketContext = btc ? computeMarketContext({ h1: btc.data.h1.slice(Math.max(0, btc.h1End - 249), btc.h1End + 1), h4: btc.data.h4.slice(Math.max(0, btc.h4End - 249), btc.h4End + 1) }) : undefined;

    for (const candidate of selected) {
      const item = available.find((entry) => entry.ticker.symbol === candidate.symbol)!;
      const slices = {
        m15: item.data.m15.slice(Math.max(0, item.m15End - 249), item.m15End + 1),
        h1: item.data.h1.slice(Math.max(0, item.h1End - 249), item.h1End + 1),
        h4: item.data.h4.slice(Math.max(0, item.h4End - 249), item.h4End + 1),
      };
      const latest = slices.h1.at(-1)!.close;
      const result = scanSymbol(candidate.symbol, slices, {
        priceChangePercent: candidate.priceChangePercent,
        quoteVolume: candidate.quoteVolume,
        candidateReasons: candidate.candidateReasons,
        priceValidation: {
          price: latest,
          priceSource: "completed_candle",
          binancePrice: null,
          gatePrice: null,
          priceDiscrepancyPct: null,
          priceValidated: false,
          priceValidationStatus: "BINANCE_ONLY",
        },
      }, { marketContext });
      if (!result || result.tier === "NONE") continue;
      const plan: SignalPlan = {
        symbol: result.symbol,
        signalIndex: item.h1End,
        signalTime: time,
        entryType: result.entryType,
        entry: result.entry,
        stopLoss: result.stopLoss,
        target: result.takeProfit1,
        setupType: result.setup.type,
        regime: result.regime.regime,
        tier: result.tier,
        qualityScore: result.setup.qualityScore,
        marketContext: result.marketContext,
      };
      trades.push(simulateLongTrade(plan, item.data.h1, DEFAULT_SIMULATION_CONFIG));
    }
  }

  const portfolio = simulatePortfolio(trades, {
    initialEquity: config.initialEquity,
    riskPerTrade: config.riskPerTrade,
    maxConcurrentPositions: config.maxConcurrentPositions,
  });
  const metrics = computeMetrics(trades, portfolio);
  const gitCommit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const runId = createHash("sha256").update(JSON.stringify({ config, gitCommit, start, end, signalVersion: SIGNAL_VERSION })).digest("hex").slice(0, 16);
  const datasetChecksums = Object.fromEntries([...stores].map(([symbol, data]) => [
    symbol,
    Object.fromEntries((Object.keys(data) as Array<keyof SymbolData>).map((interval) => [
      interval,
      createHash("sha256").update(JSON.stringify(data[interval])).digest("hex"),
    ])),
  ]));
  const report = roundObject({
    runId,
    gitCommit,
    date: new Date().toISOString(),
    datasetPeriod: { start: new Date(start).toISOString(), end: new Date(end).toISOString() },
    symbols: [...stores.keys()],
    universeMethod: "configured symbols gated by each symbol's first available candle at time T",
    dataSource: "Binance public REST klines, native 15m, 1h, and 4h",
    datasetChecksums,
    randomSeed: config.seed,
    fees: { entry: DEFAULT_SIMULATION_CONFIG.entryFeeRate, exit: DEFAULT_SIMULATION_CONFIG.exitFeeRate },
    slippage: DEFAULT_SIMULATION_CONFIG.slippageRate,
    parameters: { ...config, simulation: DEFAULT_SIMULATION_CONFIG },
    signalVersion: SIGNAL_VERSION,
    walkForward: { train: "first 60%", validation: "next 20%", test: "final 20%", optimizedOnTest: false },
    metrics,
    portfolio: { initialEquity: portfolio.initialEquity, finalEquity: portfolio.finalEquity, maxDrawdownPct: portfolio.maxDrawdownPct, skippedForCapacity: portfolio.skippedForCapacity },
    breakdowns: {
      setup: breakdown(trades, (trade) => trade.setupType),
      regime: breakdown(trades, (trade) => trade.regime),
      symbol: breakdown(trades, (trade) => trade.symbol),
      month: breakdown(trades, (trade) => new Date(trade.signalTime).toISOString().slice(0, 7)),
      tier: breakdown(trades, (trade) => trade.tier),
      qualityScoreBucket: breakdown(trades, (trade) => `${Math.floor(trade.qualityScore / 10) * 10}-${Math.floor(trade.qualityScore / 10) * 10 + 9}`),
      split: breakdown(trades, (trade) => splitFor(trade.signalTime, firstSignalTime, end)),
    },
  });
  await mkdir(config.outputDir, { recursive: true });
  const stem = `${new Date().toISOString().slice(0, 10)}_v5_${runId}`;
  await writeFile(resolve(config.outputDir, `${stem}.json`), `${JSON.stringify(report, null, 2)}\n`);
  const markdown = `# Crypto Scanner v5 backtest ${runId}\n\n- Commit: \`${gitCommit}\`\n- Period: ${new Date(start).toISOString()} to ${new Date(end).toISOString()}\n- Native intervals: 15m, 1h, 4h\n- Signals: ${metrics.signals}\n- Filled: ${metrics.filled}\n- Net expectancy: ${metrics.expectancyNetPct.toFixed(3)}%\n- Maximum drawdown: ${metrics.maximumDrawdownPct.toFixed(2)}%\n- Final equity: ${metrics.finalEquity.toFixed(2)}\n\nThis artifact reports observed backtest results. It is not a promise of future performance.\n`;
  await writeFile(resolve(config.outputDir, `${stem}.md`), markdown);
  console.log(`Wrote ${stem}.json and ${stem}.md to ${config.outputDir}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
