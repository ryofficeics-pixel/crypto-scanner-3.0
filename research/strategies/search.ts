/**
 * Strategy search with a pre-registered selection protocol (no holdout peeking):
 *   1. Evaluate every configuration on TRAIN only.
 *   2. Candidates = top 25 by TRAIN Sharpe.
 *   3. Pick = best VALIDATION Sharpe among candidates.
 *   4. Report HOLDOUT once for the pick and baselines; Deflated Sharpe Ratio for the number of trials.
 * Usage: tsx research/strategies/search.ts <daily.json> [--mode spot|perp] [--out file]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { STABLE_BASES } from "../../lib/market/binance";
import { backtest, buildPanel, PERP_COSTS, SPOT_COSTS, summarize, type CostAssumptions, type DailyBar, type Panel, type PerformanceSummary, type StrategyParams } from "../../lib/strategies/extreme";

export const PERIODS = {
  TRAIN: [Date.UTC(2018, 6, 1), Date.UTC(2022, 11, 31)],
  VALIDATION: [Date.UTC(2023, 0, 1), Date.UTC(2024, 5, 30)],
  HOLDOUT: [Date.UTC(2024, 6, 1), Date.UTC(2100, 0, 1)],
} as const;

/** Non-crypto or pegged instruments that must never enter a crypto momentum universe. */
export const NON_CRYPTO = new Set(["XAUTUSDT", "PAXGUSDT", "RWUSDUSDT", "USTUSDT", "NVDABUSDT", "SOXLBUSDT", "CRCLBUSDT", "ANTBUSDT", "SPCXBUSDT"]);

export function loadPanel(path: string): Panel {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, number[][]>;
  const series: Record<string, DailyBar[]> = {};
  for (const [symbol, rows] of Object.entries(raw)) {
    if (!/^[A-Z0-9]+USDT$/.test(symbol) || NON_CRYPTO.has(symbol) || STABLE_BASES.has(symbol.slice(0, -4))) continue;
    series[symbol] = rows.map(([openTime, open, high, low, close, quoteVolume]) => ({ openTime, open, high, low, close, quoteVolume }));
  }
  return buildPanel(series);
}

function grid(longShortModes: boolean[]): StrategyParams[] {
  const out: StrategyParams[] = [];
  const base = { minHistory: 60, skip: 0, holdings: 5, absoluteFilter: false, btcFilter: 0, inverseVol: false, longShort: false, universeSize: 20, lookback: 30, rebalanceDays: 7 };
  for (const longShort of longShortModes) {
    for (const universeSize of [20, 40]) for (const lookback of [7, 14, 30, 60, 90]) for (const skip of [0, 1]) for (const holdings of [3, 5, 10])
      for (const rebalanceDays of [3, 7, 14]) for (const absoluteFilter of [false, true]) for (const btcFilter of [0, 100, 200]) for (const inverseVol of [false, true])
        out.push({ ...base, family: "XSMOM", longShort, universeSize, lookback, skip, holdings, rebalanceDays, absoluteFilter, btcFilter, inverseVol });
    for (const universeSize of [20, 40]) for (const lookback of [20, 50, 100, 200]) for (const rebalanceDays of [1, 3, 7]) for (const absoluteFilter of [false, true])
      for (const btcFilter of [0, 100, 200]) for (const inverseVol of [false, true])
        out.push({ ...base, family: "TREND", longShort, universeSize, lookback, rebalanceDays, absoluteFilter, btcFilter, inverseVol });
    for (const universeSize of [20, 40]) for (const lookback of [3, 7, 14]) for (const holdings of [3, 5, 10]) for (const rebalanceDays of [3, 7]) for (const btcFilter of [0, 200])
      out.push({ ...base, family: "REVERSAL", longShort, universeSize, lookback, holdings, rebalanceDays, btcFilter });
    for (const lookback of [20, 50, 100, 150, 200]) out.push({ ...base, family: "BTC_TREND", longShort, lookback, rebalanceDays: 1 });
  }
  for (const universeSize of [10, 20, 40]) for (const btcFilter of [0, 100, 200]) for (const rebalanceDays of [7, 30])
    out.push({ ...base, family: "EQUAL_WEIGHT", universeSize, btcFilter, rebalanceDays });
  return out;
}

export function label(p: StrategyParams): string {
  if (p.family === "BTC_TREND") return `BTC_TREND sma${p.lookback}${p.longShort ? " LS" : ""}`;
  if (p.family === "EQUAL_WEIGHT") return `EW top${p.universeSize} reb${p.rebalanceDays} btc${p.btcFilter}`;
  return `${p.family}${p.longShort ? " LS" : ""} u${p.universeSize} L${p.lookback}s${p.skip} k${p.holdings} r${p.rebalanceDays}${p.absoluteFilter ? " abs" : ""} btc${p.btcFilter}${p.inverseVol ? " iv" : ""}`;
}

/** Standard normal CDF (Abramowitz-Stegun). */
function phi(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
function inverseNormal(p: number): number {
  let lo = -10, hi = 10;
  for (let i = 0; i < 100; i++) { const mid = (lo + hi) / 2; if (phi(mid) < p) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

/** Deflated Sharpe Ratio (Bailey & Lopez de Prado 2014), daily non-annualized inputs. */
export function deflatedSharpe(returns: number[], trialSharpesDaily: number[]): { dsr: number; expectedMaxSharpe: number } {
  const n = returns.length;
  const m = returns.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(returns.reduce((s, v) => s + (v - m) ** 2, 0) / (n - 1));
  const sr = m / sd;
  const skew = returns.reduce((s, v) => s + ((v - m) / sd) ** 3, 0) / n;
  const kurt = returns.reduce((s, v) => s + ((v - m) / sd) ** 4, 0) / n;
  const N = trialSharpesDaily.length;
  const mu = trialSharpesDaily.reduce((s, v) => s + v, 0) / N;
  const varTrials = trialSharpesDaily.reduce((s, v) => s + (v - mu) ** 2, 0) / (N - 1);
  const gamma = 0.5772156649;
  const expectedMax = Math.sqrt(varTrials) * ((1 - gamma) * inverseNormal(1 - 1 / N) + gamma * inverseNormal(1 - 1 / (N * Math.E)));
  const z = ((sr - expectedMax) * Math.sqrt(n - 1)) / Math.sqrt(1 - skew * sr + ((kurt - 1) / 4) * sr * sr);
  return { dsr: phi(z), expectedMaxSharpe: expectedMax * Math.sqrt(365) };
}

function fmt(s: PerformanceSummary): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  return `Sharpe ${s.sharpe.toFixed(2)} | CAGR ${pct(s.cagr)} | MaxDD ${pct(s.maxDrawdown)} | Calmar ${s.calmar.toFixed(2)} | exp ${s.avgExposure.toFixed(2)} | turn/yr ${s.annualTurnover.toFixed(0)}x`;
}

export function evaluate(panel: Panel, params: StrategyParams, costs: CostAssumptions, period: readonly [number, number]) {
  const result = backtest(panel, params, costs, period[0], period[1]);
  return { result, summary: summarize(result) };
}

if (process.argv[1]?.endsWith("search.ts")) {
  const path = process.argv[2];
  const mode = process.argv.includes("--mode") ? process.argv[process.argv.indexOf("--mode") + 1] : "spot";
  const outPath = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
  const panel = loadPanel(path);
  const costs = mode === "perp" ? PERP_COSTS : SPOT_COSTS;
  const configs = grid(mode === "perp" ? [false, true] : [false]);
  console.log(`${mode}: ${panel.symbols.length} symbols, ${panel.dates.length} days, ${configs.length} configurations`);
  const started = Date.now();
  const train = configs.map((params) => ({ params, ...evaluate(panel, params, costs, PERIODS.TRAIN) }));
  console.log(`train evaluated in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  train.sort((a, b) => b.summary.sharpe - a.summary.sharpe);
  const candidates = train.slice(0, 25).map((item) => ({ ...item, validation: evaluate(panel, item.params, costs, PERIODS.VALIDATION).summary }));
  const pick = [...candidates].sort((a, b) => b.validation.sharpe - a.validation.sharpe)[0];
  const holdout = evaluate(panel, pick.params, costs, PERIODS.HOLDOUT);
  const trialSharpes = train.map((item) => item.summary.sharpe / Math.sqrt(365));
  const dsr = deflatedSharpe(pick.result.dailyReturns, trialSharpes);

  const baselines: Record<string, StrategyParams> = {
    "BTC buy&hold": { family: "BTC_TREND", lookback: 1, longShort: false, universeSize: 1, minHistory: 60, skip: 0, holdings: 1, rebalanceDays: 1, absoluteFilter: false, btcFilter: 0, inverseVol: false },
    "EW top20 weekly": { family: "EQUAL_WEIGHT", universeSize: 20, btcFilter: 0, rebalanceDays: 7, longShort: false, minHistory: 60, skip: 0, holdings: 20, lookback: 30, absoluteFilter: false, inverseVol: false },
  };
  baselines["BTC buy&hold"] = { ...baselines["BTC buy&hold"], family: "BTC_HOLD" };

  const lines: string[] = [];
  const log = (line: string) => { console.log(line); lines.push(line); };
  log(`\nTop 10 by TRAIN Sharpe (${configs.length} trials):`);
  for (const item of train.slice(0, 10)) log(`  ${label(item.params).padEnd(52)} ${fmt(item.summary)}`);
  log(`\nTop-25 candidates on VALIDATION:`);
  for (const item of [...candidates].sort((a, b) => b.validation.sharpe - a.validation.sharpe).slice(0, 10)) log(`  ${label(item.params).padEnd(52)} ${fmt(item.validation)}`);
  log(`\nPICK: ${label(pick.params)}`);
  log(`  TRAIN      ${fmt(pick.summary)}`);
  log(`  VALIDATION ${fmt(pick.validation)}`);
  log(`  HOLDOUT    ${fmt(holdout.summary)}`);
  log(`  Deflated Sharpe (train, ${configs.length} trials): DSR=${dsr.dsr.toFixed(3)}, expected max Sharpe under null ${dsr.expectedMaxSharpe.toFixed(2)}`);
  for (const [name, params] of Object.entries(baselines)) {
    log(`  baseline ${name.padEnd(16)} TRAIN ${fmt(evaluate(panel, params, SPOT_COSTS, PERIODS.TRAIN).summary)}`);
    log(`  baseline ${name.padEnd(16)} VALID ${fmt(evaluate(panel, params, SPOT_COSTS, PERIODS.VALIDATION).summary)}`);
    log(`  baseline ${name.padEnd(16)} HOLD  ${fmt(evaluate(panel, params, SPOT_COSTS, PERIODS.HOLDOUT).summary)}`);
  }
  if (outPath) writeFileSync(outPath, JSON.stringify({ mode, trials: configs.length, pick: pick.params, train: pick.summary, validation: pick.validation, holdout: holdout.summary, dsr, top: train.slice(0, 50).map((t) => ({ label: label(t.params), params: t.params, train: t.summary })), log: lines }, null, 2));
}
