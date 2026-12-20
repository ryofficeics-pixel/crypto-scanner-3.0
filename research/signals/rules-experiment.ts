/**
 * Pre-registered rule experiment (v6.1 candidate). Compares signal rule sets on identical point-in-time data.
 * Hypotheses and the adoption rule are fixed in docs/research/SIGNAL_RULES_V61.md before running.
 *
 * Usage: npx tsx research/signals/rules-experiment.ts <rawDir> [spot|perp|both]
 * rawDir holds `<spot|perp>-<SYMBOL>.json` = { m15: [openTime,o,h,l,c,v,closeTime,quoteVolume][], funding: [time,rate][] }
 * (Binance public bulk data, data.binance.vision, 15m klines + funding; 1h/4h are aggregated from complete 15m bars).
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Candle, Instrument } from "@/lib/market/types";
import { V600_RULES, type SignalRules } from "@/lib/scoring";
import { runBacktest, type RunnerConfig } from "../backtest/runner";
import type { Dataset, SymbolSeries } from "../backtest/data";
import type { BacktestMetrics } from "../backtest/metrics";

const SYMBOLS = "BTCUSDT ETHUSDT SOLUSDT BNBUSDT XRPUSDT DOGEUSDT ADAUSDT LINKUSDT AVAXUSDT DOTUSDT".split(" ");
const M15 = 15 * 60_000;

export const VARIANTS: Record<string, SignalRules> = {
  "v6.0.0 baseline": V600_RULES,
  "H1 LSR recency (6x4h)": { ...V600_RULES, lsrRecencyBars: 6 },
  "H2 BTC SMA100 gate": { ...V600_RULES, btcRegimeGate: true },
  "H1+H2": { lsrRecencyBars: 6, btcRegimeGate: true },
};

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

function load(rawDir: string, kind: "spot" | "perp"): Dataset {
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
