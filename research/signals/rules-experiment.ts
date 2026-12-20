/**
 * Pre-registered rule experiment (v6.1 candidate). Compares signal rule sets on identical point-in-time data.
 * Hypotheses and the adoption rule are fixed in docs/research/SIGNAL_RULES_V61.md before running.
 *
 * Usage: npx tsx research/signals/rules-experiment.ts <rawDir> [spot|perp|both]
 * rawDir holds `<spot|perp>-<SYMBOL>.json` = { m15: [openTime,o,h,l,c,v,closeTime,quoteVolume][], funding: [time,rate][] }
 * (Binance public bulk data, data.binance.vision, 15m klines + funding; 1h/4h are aggregated from complete 15m bars).
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { V600_RULES, type SignalRules } from "@/lib/scoring";
import { runBacktest, type RunnerConfig } from "../backtest/runner";
import { load } from "./bulk-data";
import type { BacktestMetrics } from "../backtest/metrics";

export const VARIANTS: Record<string, SignalRules> = {
  "v6.0.0 baseline": V600_RULES,
  "H1 LSR recency (6x4h)": { ...V600_RULES, lsrRecencyBars: 6 },
  "H2 BTC SMA100 gate": { ...V600_RULES, btcRegimeGate: true },
  "H1+H2": { lsrRecencyBars: 6, btcRegimeGate: true },
};

const pick = (m: BacktestMetrics) => ({
  n: m.filled, win: m.winRate, exp: m.expectancyNetPct, ci: m.expectancyNetPctCI, pf: m.profitFactor, dd: m.maximumDrawdownPct, ret: m.totalReturnPct,
});

function main() {
  const [rawDir, which = "both"] = process.argv.slice(2);
  const kinds = (which === "both" ? ["spot", "perp"] : [which]) as Array<"spot" | "perp">;
  const out: Record<string, unknown> = {};
  for (const kind of kinds) {
    const dataset = load(rawDir, kind);
    console.log(`${kind}: ${new Date(dataset.start).toISOString()} → ${new Date(dataset.end).toISOString()}`);
    for (const [name, rules] of Object.entries(VARIANTS)) {
      const config: RunnerConfig = {
        stepHours: 12, warmupDays: 120, deepScanCount: 25,
        portfolio: { initialEquity: 10_000, riskPerTrade: 0.01, maxConcurrentPositions: 5, maxNotionalFraction: 1 },
        seed: "v61-rules", ablations: [], splits: { train: 0.6, validation: 0.8 }, folds: 4, rules,
      };
      const t0 = Date.now();
      const report = runBacktest(dataset, config);
      const p = report.production;
      const setups = (p.breakdowns.setup ?? {}) as Record<string, { filled: number; expectancyNetPct: number }>;
      const directions = (p.breakdowns.direction ?? {}) as Record<string, { filled: number; expectancyNetPct: number }>;
      out[`${kind} | ${name}`] = {
        all: pick(p.metrics), split: Object.fromEntries(Object.entries(p.bySplit).map(([k, m]) => [k, pick(m)])),
        doubleCosts: pick(report.stress.doubleCosts), delayed: pick(report.stress.delayedFillTwoBars),
        setups: Object.fromEntries(Object.entries(setups).map(([k, v]) => [k, { n: v.filled, exp: v.expectancyNetPct }])),
        directions: Object.fromEntries(Object.entries(directions).map(([k, v]) => [k, { n: v.filled, exp: v.expectancyNetPct }])),
        folds: p.folds.map((f) => ({ start: f.start, ...pick(f.metrics) })),
        baselines: report.baselines,
        seconds: Math.round((Date.now() - t0) / 1000),
      };
      const r = out[`${kind} | ${name}`] as { split: Record<string, ReturnType<typeof pick>> };
      const fmt = (m?: ReturnType<typeof pick>) => (m ? `n=${m.n} exp=${m.exp.toFixed(3)}%` : "n/a");
      console.log(`${kind} | ${name} | ALL ${fmt(pick(p.metrics))} | TRAIN ${fmt(r.split.TRAIN)} | VAL ${fmt(r.split.VALIDATION)} | HOLDOUT ${fmt(r.split.TEST_HOLDOUT)} | 2xcost ${fmt(pick(report.stress.doubleCosts))} | setups ${JSON.stringify(Object.fromEntries(Object.entries(setups).map(([k, v]) => [k.slice(0, 6), v.filled])))}`);
    }
  }
  mkdirSync("research/artifacts", { recursive: true });
  writeFileSync(`research/artifacts/rules-experiment-${which}.json`, `${JSON.stringify(out, (_, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v), 2)}\n`);
}

main();
