/**
 * Novel strategy tests. Parameters are fixed in lib/strategies/novel.ts BEFORE any result was seen (no tuning).
 * Pre-registered winner rule (all must hold):
 *   W1 Sharpe > 0 in TRAIN, VALIDATION and HOLDOUT.
 *   W2 HOLDOUT Sharpe >= 0.55 (the live Extreme rule's holdout Sharpe).
 *   W3 HOLDOUT Sharpe > 0 at 2x costs.
 *   W4 Beats its own baseline's Sharpe in both VALIDATION and HOLDOUT.
 *   W5 At least 30 trades over all periods.
 * Usage: tsx research/strategies/novel.ts <daily.json> <perp.json>
 */
import { readFileSync } from "node:fs";
import { backtest, buildPanel, PERP_COSTS, SPOT_COSTS, summarize, type BacktestResult, type CostAssumptions, type DailyBar, type Panel, type StrategyParams, type WeightFn } from "../../lib/strategies/extreme";
import { ALT_MOMENTUM, carryState, correlationGateFn, correlationRegime, NOVEL_PARAMS, rotateToBtcFn, squeezeSetup, volScaledTrendFn, weekendFadeFn } from "../../lib/strategies/novel";
import { loadPanel, PERIODS } from "./search";

type PeriodName = keyof typeof PERIODS;
const NAMES: PeriodName[] = ["TRAIN", "VALIDATION", "HOLDOUT"];
const DAY = 86_400_000;

interface Row { name: string; baseline?: string; trades: number; stats: Record<PeriodName, ReturnType<typeof summarize>>; stress: Record<PeriodName, ReturnType<typeof summarize>>; periods?: Partial<Record<PeriodName, readonly [number, number]>> }

function run(panel: Panel, name: string, costs: CostAssumptions, fn: WeightFn | undefined, params: StrategyParams, baseline?: string): Row {
  const stats = {} as Row["stats"];
  const stress = {} as Row["stress"];
  let trades = 0;
  for (const period of NAMES) {
    const [from, to] = PERIODS[period];
    const result = backtest(panel, params, costs, from, to, fn);
    trades += result.trades;
    stats[period] = summarize(result);
    stress[period] = summarize(backtest(panel, params, { tradeCost: costs.tradeCost * 2, longFundingPerDay: costs.longFundingPerDay }, from, to, fn));
  }
  return { name, baseline, trades, stats, stress };
}

function fromReturns(dates: number[], returns: number[], exposure: number[], turnover: number, trades: number): BacktestResult {
  let equity = 1;
  return { dates, dailyReturns: returns, equity: returns.map((r) => (equity *= Math.max(0, 1 + r))), grossExposure: exposure, turnover, trades };
}

function slice(result: BacktestResult, [from, to]: readonly [number, number]): BacktestResult {
  const keep = result.dates.map((date, i) => (date >= from && date <= to ? i : -1)).filter((i) => i >= 0);
  return fromReturns(keep.map((i) => result.dates[i]), keep.map((i) => result.dailyReturns[i]), keep.map((i) => result.grossExposure[i]), 0, 0);
}

interface PerpData { k: number[][]; f: Record<string, number>; oi: Record<string, number> }

/** Spot long + perp short, half notional each per unit of capital; funding received on the short leg. */
function carry(spot: Panel, perps: Record<string, PerpData>, costMultiplier: number): BacktestResult {
  const dates = spot.dates;
  const symbols = Object.keys(perps).filter((symbol) => spot.symbols.includes(symbol));
  const perpPanel = buildPanel(Object.fromEntries(symbols.map((symbol) => [symbol, perps[symbol].k.map(([openTime, open, high, low, close, quoteVolume]) => ({ openTime, open, high, low, close, quoteVolume }) as DailyBar)])));
  const pIndex = (symbol: string, date: number) => ({ s: perpPanel.symbols.indexOf(symbol), d: Math.round((date - perpPanel.dates[0]) / DAY) });
  const state = new Map<string, boolean>();
  let held = new Map<string, number>();
  const returns: number[] = []; const out: number[] = []; const exposure: number[] = [];
  let turnover = 0; let trades = 0;
  const diag = { basis: 0, funding: 0, cost: 0 };
  const legCost = (SPOT_COSTS.tradeCost + PERP_COSTS.tradeCost) * costMultiplier;
  for (let d = 0; d < dates.length - 2; d++) {
    const active: Array<{ symbol: string; f: number }> = [];
    for (const symbol of symbols) {
      const f = perps[symbol].f[String(dates[d])];
      const on = carryState(f, state.get(symbol) ?? false);
      state.set(symbol, on);
      if (on) active.push({ symbol, f });
    }
    // Keep held names while their state stays on; fill free slots by highest funding (no daily re-ranking churn).
    const slots = Math.round(1 / NOVEL_PARAMS.carry.maxWeight);
    const target = new Map([...held.keys()].filter((symbol) => state.get(symbol)).map((symbol) => [symbol, NOVEL_PARAMS.carry.maxWeight] as const));
    for (const item of active.sort((a, b) => b.f - a.f || a.symbol.localeCompare(b.symbol))) {
      if (target.size >= slots) break;
      if (!target.has(item.symbol)) target.set(item.symbol, NOVEL_PARAMS.carry.maxWeight);
    }
    let cost = 0;
    for (const symbol of new Set([...held.keys(), ...target.keys()])) {
      const delta = Math.abs((target.get(symbol) ?? 0) - (held.get(symbol) ?? 0));
      if (delta > 1e-9) { trades++; turnover += delta; cost += delta * 0.5 * legCost; }
    }
    held = target;
    let r = 0;
    for (const [symbol, w] of held) {
      const s = spot.symbols.indexOf(symbol);
      const p = pIndex(symbol, dates[d]);
      const rs = spot.open[s][d + 2] / spot.open[s][d + 1] - 1;
      const rp = perpPanel.open[p.s]?.[p.d + 2] / perpPanel.open[p.s]?.[p.d + 1] - 1;
      const f = perps[symbol].f[String(dates[d + 1])];
      if (!Number.isFinite(rs) || !Number.isFinite(rp) || !Number.isFinite(f)) { cost += w * 0.5 * legCost; held.delete(symbol); continue; }
      r += w * 0.5 * (rs - rp + f);
      diag.basis += w * 0.5 * (rs - rp); diag.funding += w * 0.5 * f;
    }
    diag.cost += cost;
    returns.push(r - cost); out.push(dates[d + 1]); exposure.push([...held.values()].reduce((a, b) => a + b, 0));
  }
  if (costMultiplier === 1) console.log("carry sums (simple): basis", diag.basis.toFixed(3), "funding", diag.funding.toFixed(3), "cost", diag.cost.toFixed(3), "trades", trades);
  return fromReturns(out, returns, exposure, turnover, trades);
}

/** Long perp after a squeeze setup; exit on funding flip (>0) or after 14 days. Actual funding paid/received. */
function squeeze(perps: Record<string, PerpData>, costMultiplier: number): BacktestResult {
  const symbols = Object.keys(perps).filter((symbol) => Object.keys(perps[symbol].oi).length > 0);
  const panel = buildPanel(Object.fromEntries(symbols.map((symbol) => [symbol, perps[symbol].k.map(([openTime, open, high, low, close, quoteVolume]) => ({ openTime, open, high, low, close, quoteVolume }) as DailyBar)])));
  const oi = panel.symbols.map((symbol) => panel.dates.map((date) => perps[symbol].oi[String(date)] ?? NaN));
  const funding = panel.symbols.map((symbol) => panel.dates.map((date) => perps[symbol].f[String(date)] ?? NaN));
  const age = new Map<number, number>();
  const returns: number[] = []; const out: number[] = []; const exposure: number[] = [];
  let turnover = 0; let trades = 0;
  const cost1 = PERP_COSTS.tradeCost * costMultiplier;
  const w = NOVEL_PARAMS.squeeze.maxWeight;
  for (let d = 3; d < panel.dates.length - 2; d++) {
    let cost = 0;
    for (const [s, held] of [...age]) {
      if (funding[s][d] > 0 || held >= NOVEL_PARAMS.squeeze.maxHoldDays) { age.delete(s); cost += w * cost1; turnover += w; trades++; }
    }
    for (let s = 0; s < panel.symbols.length; s++) {
      if (age.size >= Math.round(1 / w) || age.has(s)) continue;
      if (squeezeSetup(panel.close[s], oi[s], funding[s], d)) { age.set(s, 0); cost += w * cost1; turnover += w; trades++; }
    }
    let r = 0;
    for (const [s, held] of [...age]) {
      const rp = panel.open[s][d + 2] / panel.open[s][d + 1] - 1;
      const f = funding[s][d + 1];
      if (!Number.isFinite(rp)) { age.delete(s); continue; }
      r += w * (rp - (Number.isFinite(f) ? f : 0));
      age.set(s, held + 1);
    }
    returns.push(r - cost); out.push(panel.dates[d + 1]); exposure.push(age.size * w);
  }
  return fromReturns(out, returns, exposure, turnover, trades);
}

function customRow(name: string, base: BacktestResult, stressed: BacktestResult, periods: Record<PeriodName, readonly [number, number]>, baseline?: string): Row {
  const stats = {} as Row["stats"]; const stress = {} as Row["stress"];
  for (const period of NAMES) { stats[period] = summarize(slice(base, periods[period])); stress[period] = summarize(slice(stressed, periods[period])); }
  return { name, baseline, trades: base.trades, stats, stress, periods };
}

function main() {
  const [dailyPath, perpPath] = process.argv.slice(2);
  const spot = loadPanel(dailyPath);
  const perps = JSON.parse(readFileSync(perpPath, "utf8")) as Record<string, PerpData>;
  const btc = spot.symbols.indexOf("BTCUSDT");
  const base: StrategyParams = { ...ALT_MOMENTUM, rebalanceDays: 1 };
  const rows: Row[] = [];
  rows.push(run(spot, "Baseline: BTC buy & hold", SPOT_COSTS, undefined, { ...base, family: "BTC_HOLD" }));
  rows.push(run(spot, "Baseline: Extreme (BTC SMA100)", SPOT_COSTS, undefined, { ...base, family: "BTC_TREND", lookback: 100 }));
  rows.push(run(spot, "Baseline: alt momentum (top20, 30d, k5, weekly)", SPOT_COSTS, undefined, ALT_MOMENTUM));
  rows.push(run(spot, "Baseline: alt SMA100 slots, else cash", SPOT_COSTS, rotateToBtcFn(btc, 20, 100, false), { ...base, rebalanceDays: 7 }));
  rows.push(run(spot, "#5 Vol-scaled Extreme (40% target)", SPOT_COSTS, volScaledTrendFn(btc), base, "Baseline: Extreme (BTC SMA100)"));
  const regime = correlationRegime(spot, btc);
  rows.push(run(spot, "#4 Correlation kill-switch + alt momentum", SPOT_COSTS, correlationGateFn(regime.allowed, btc), base, "Baseline: alt momentum (top20, 30d, k5, weekly)"));
  rows.push(run(spot, "#7 Alt SMA100 slots rotate into BTC trend", SPOT_COSTS, rotateToBtcFn(btc), { ...base, rebalanceDays: 7 }, "Baseline: alt SMA100 slots, else cash"));
  rows.push(run(spot, "#6 Weekend fade BTC (spot, long only)", SPOT_COSTS, weekendFadeFn(btc, false), base, "Baseline: BTC buy & hold"));
  rows.push(run(spot, "#6 Weekend fade BTC (perp, long/short)", PERP_COSTS, weekendFadeFn(btc, true), base, "Baseline: BTC buy & hold"));
  rows.push(customRow("#1 Funding carry (spot long + perp short)", carry(spot, perps, 1), carry(spot, perps, 2), PERIODS, "Baseline: cash (market neutral)"));
  const sq = { TRAIN: [Date.UTC(2022, 0, 1), PERIODS.TRAIN[1]], VALIDATION: PERIODS.VALIDATION, HOLDOUT: PERIODS.HOLDOUT } as const;
  rows.push(customRow("#2 Short-squeeze long (OI data from 2022 only)", squeeze(perps, 1), squeeze(perps, 2), sq, "Baseline: BTC buy & hold"));

  const byName = new Map(rows.map((row) => [row.name, row]));
  const fmt = (x: ReturnType<typeof summarize>) => `${x.sharpe.toFixed(2).padStart(5)} ${(x.cagr * 100).toFixed(1).padStart(6)}% ${(x.maxDrawdown * 100).toFixed(0).padStart(3)}%`;
  console.log("name | TRAIN sharpe cagr dd | VALIDATION | HOLDOUT | holdout@2x | trades | verdict");
  for (const row of rows) {
    let verdict = "";
    if (row.baseline) {
      const b = byName.get(row.baseline);
      const fails: string[] = [];
      if (!NAMES.every((p) => row.stats[p].sharpe > 0)) fails.push("W1");
      if (row.stats.HOLDOUT.sharpe < 0.55) fails.push("W2");
      if (!(row.stress.HOLDOUT.sharpe > 0)) fails.push("W3");
      if (b && !(row.stats.VALIDATION.sharpe > b.stats.VALIDATION.sharpe && row.stats.HOLDOUT.sharpe > b.stats.HOLDOUT.sharpe)) fails.push("W4");
      if (row.trades < 30) fails.push("W5");
      verdict = fails.length ? `FAIL ${fails.join(",")}` : "WIN";
    }
    console.log(`${row.name} | ${NAMES.map((p) => fmt(row.stats[p])).join(" | ")} | ${fmt(row.stress.HOLDOUT)} | ${row.trades} | ${verdict}`);
  }
  console.log(JSON.stringify(rows.map((row) => ({ name: row.name, trades: row.trades, ...Object.fromEntries(NAMES.map((p) => [p, { sharpe: +row.stats[p].sharpe.toFixed(2), cagr: +row.stats[p].cagr.toFixed(3), maxDrawdown: +row.stats[p].maxDrawdown.toFixed(3), exposure: +row.stats[p].avgExposure.toFixed(2) }])) }))));
  const last = regime.corr.length - 1;
  console.log("latest corr", regime.corr[last].toFixed(3), "allowed", regime.allowed[last]);
}
main();
