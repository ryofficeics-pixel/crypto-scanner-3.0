/**
 * Pre-registered spot edge experiment (v6.2 candidate). Hypotheses and adoption rule: docs/research/SPOT_EDGE_V62.md.
 * Base = production v6.1.0 spot rules. Filters act on the base decisions; S4 changes only the simulated target.
 *
 * Usage: npx tsx research/signals/spot-edge-experiment.ts <rawDir> [tag] [variant,variant]  (tag names the artifact, e.g. "confirm")
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { generateDecisions, simulateDecisions, evaluate, variant, type Decision, type RunnerConfig } from "../backtest/runner";
import { DEFAULT_SIMULATION_CONFIG } from "../backtest/simulator";
import type { BacktestMetrics } from "../backtest/metrics";
import { load } from "./bulk-data";

type Filter = (d: Decision) => boolean;
const all: Filter = () => true;
export const topTier: Filter = (d) => d.result.tier === "S" || d.result.tier === "A";
export const costAwareRR: Filter = (d) => typeof d.result.netRiskRewardT1 === "number" && Number.isFinite(d.result.netRiskRewardT1) && d.result.netRiskRewardT1 >= 2;
export const relStrength: Filter = (d) => {
  const rs = d.result.relativeStrength;
  const v = rs?.aligned ? rs.vsBenchmark?.d7 : null;
  return typeof v === "number" && Number.isFinite(v) && v > 0;
};
/** S4: target = entry + 3R; stop unchanged. */
export const widenTarget = (d: Decision): Decision => ({ ...d, result: { ...d.result, takeProfit1: d.result.entry + 3 * (d.result.entry - d.result.stopLoss) } });

export const SPOT_VARIANTS: Record<string, { filter: Filter; wide: boolean }> = {
  "v6.1.0 base": { filter: all, wide: false },
  "S1 top tier": { filter: topTier, wide: false },
  "S2 net R:R >= 2": { filter: costAwareRR, wide: false },
  "S3 RS vs BTC 7d > 0": { filter: relStrength, wide: false },
  "S4 target 3R": { filter: all, wide: true },
  "S3+S4": { filter: relStrength, wide: true },
  "S2+S3": { filter: (d) => costAwareRR(d) && relStrength(d), wide: false },
};

const pick = (m: BacktestMetrics) => ({ n: m.filled, win: m.winRate, exp: m.expectancyNetPct, ci: m.expectancyNetPctCI, pf: m.profitFactor, dd: m.maximumDrawdownPct, ret: m.totalReturnPct });

function main() {
  const [rawDir, tag = "", only = ""] = process.argv.slice(2);
  const chosen = only ? only.split(",") : Object.keys(SPOT_VARIANTS);
  const dataset = load(rawDir, "spot");
  const config: RunnerConfig = {
    stepHours: 12, warmupDays: 120, deepScanCount: 25,
    portfolio: { initialEquity: 10_000, riskPerTrade: 0.01, maxConcurrentPositions: 5, maxNotionalFraction: 1 },
    seed: "v61-rules", ablations: [], splits: { train: 0.6, validation: 0.8 }, folds: 4,
  };
  const sim = DEFAULT_SIMULATION_CONFIG;
  const double = { ...sim, entryFeeRate: sim.entryFeeRate * 2, exitFeeRate: sim.exitFeeRate * 2, slippageRate: sim.slippageRate * 2 };
  const first = dataset.start + config.warmupDays * 86_400_000;
  const period = { start: first, end: dataset.end };
  const base = generateDecisions(dataset, config);
  const out: Record<string, unknown> = {};
  for (const name of chosen) {
    const { filter, wide } = SPOT_VARIANTS[name];
    const decisions = base.filter(filter).map((d) => (wide ? widenTarget(d) : d));
    const trades = simulateDecisions(dataset, decisions, sim);
    const v = variant(name, trades, config, first, dataset.end);
    const row = {
      all: pick(v.metrics), split: Object.fromEntries(Object.entries(v.bySplit).map(([k, m]) => [k, pick(m)])),
      doubleCosts: pick(evaluate(simulateDecisions(dataset, decisions, double), config, period)),
      delayed: pick(evaluate(simulateDecisions(dataset, decisions, sim, 2), config, period)),
      folds: v.folds.map((f) => ({ start: f.start, ...pick(f.metrics) })),
    };
    out[name] = row;
    const f = (m?: ReturnType<typeof pick>) => (m ? `n=${m.n} ${m.exp.toFixed(3)}` : "n/a");
    console.log(`${name} | ALL ${f(row.all)} [${row.all.ci?.low.toFixed(3)}, ${row.all.ci?.high.toFixed(3)}] | VAL ${f(row.split.VALIDATION)} | HOLD ${f(row.split.TEST_HOLDOUT)} | 2x ${f(row.doubleCosts)} | folds ${row.folds.map((x) => x.exp.toFixed(2)).join(" ")}`);
  }
  mkdirSync("research/artifacts", { recursive: true });
  writeFileSync(`research/artifacts/spot-edge-experiment${tag ? `-${tag}` : ""}.json`, `${JSON.stringify(out, (_, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v), 2)}\n`);
}

main();
