/**
 * #3 Binance-listing front-run, tested on Gate spot daily candles (current Gate USDT pairs: survivorship-biased upward).
 * Rule fixed in lib/strategies/novel.ts (LISTING_PARAMS) before results. Same winner rule as novel.ts (W1-W5) vs BTC buy & hold.
 * Usage: tsx research/strategies/listing.ts <gateDir> <binance_first.json> <daily.json>
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { summarize, type BacktestResult } from "../../lib/strategies/extreme";
import { LISTING_PARAMS, listingSetup } from "../../lib/strategies/novel";
import { PERIODS } from "./search";

const DAY = 86_400_000;
const [dir, firstsPath, dailyPath] = process.argv.slice(2);
const firsts = JSON.parse(readFileSync(firstsPath, "utf8")) as Record<string, number | null>;
const btcRows = (JSON.parse(readFileSync(dailyPath, "utf8")) as Record<string, number[][]>).BTCUSDT;
const T0 = Date.UTC(2018, 6, 1);
const N = Math.floor((Date.now() - T0) / DAY);
type Series = { base: string; open: Float64Array; close: Float64Array; qv: Float64Array };
const series: Series[] = [];
let droppedLeveraged = 0; let droppedJumps = 0;
for (const file of readdirSync(dir)) {
  // Data validation (fail closed): leveraged ETF tokens rebalance/reverse-split; pairs with any >10x day-over-day
  // price jump (redenomination, bad print) are untrustworthy and dropped whole.
  if (/\d+[LS]_USDT\.json$/.test(file)) { droppedLeveraged++; continue; }
  const rows = JSON.parse(readFileSync(join(dir, file), "utf8")) as string[][];
  const s: Series = { base: file.split("_")[0], open: new Float64Array(N).fill(NaN), close: new Float64Array(N).fill(NaN), qv: new Float64Array(N).fill(NaN) };
  for (const row of rows) {
    if (row[7] !== "true") continue;
    const d = Math.round((Number(row[0]) * 1000 - T0) / DAY);
    const [qv, c, h, l, o] = row.slice(1, 6).map(Number);
    if (d < 0 || d >= N || !(o > 0 && c > 0) || h < Math.max(o, c) || l > Math.min(o, c)) continue;
    s.open[d] = o; s.close[d] = c; s.qv[d] = qv;
  }
  let jump = false;
  let prev = NaN;
  for (let d = 0; d < N && !jump; d++) {
    for (const value of [s.open[d], s.close[d]]) {
      if (!Number.isFinite(value)) continue;
      if (Number.isFinite(prev) && (value / prev > 10 || value / prev < 0.1)) jump = true;
      prev = value;
    }
  }
  if (jump) { droppedJumps++; continue; }
  series.push(s);
}
console.log(`dropped leveraged ${droppedLeveraged}, dropped >10x jumps ${droppedJumps}`);
const onBinance = (base: string, d: number) => { const t = firsts[base]; return t != null && t <= T0 + d * DAY; };

const run = (costMult: number) => {
  const held = new Map<number, number>(); // series index -> day entered
  const returns: number[] = []; const dates: number[] = []; const exposure: number[] = [];
  let trades = 0; let signals = 0; let listedWithin90 = 0; let eligibleDays = 0; let baseListed = 0;
  const w = 1 / LISTING_PARAMS.slots; const cost1 = LISTING_PARAMS.tradeCost * costMult;
  for (let d = 0; d < N - 2; d++) {
    let cost = 0;
    for (const [i, entered] of [...held]) if (d - entered >= LISTING_PARAMS.holdDays) { held.delete(i); cost += w * cost1; trades++; }
    for (let i = 0; i < series.length; i++) {
      const s = series[i];
      if (held.has(i) || onBinance(s.base, d)) continue;
      if (!listingSetup(s.open, s.close, s.qv, d)) continue;
      signals++;
      if (onBinance(s.base, d + 90)) listedWithin90++;
      if (held.size < LISTING_PARAMS.slots) { held.set(i, d); cost += w * cost1; trades++; }
    }
    let r = 0;
    for (const [i] of [...held]) {
      const s = series[i];
      const entry = s.open[d + 1]; let exit = s.open[d + 2];
      if (!Number.isFinite(entry)) { held.delete(i); continue; }
      if (!Number.isFinite(exit)) { exit = Number.isFinite(s.close[d + 1]) ? s.close[d + 1] : entry; held.delete(i); cost += w * cost1; }
      r += w * (exit / entry - 1);
    }
    if (d % 30 === 0) for (const s of series) if (Number.isFinite(s.close[d]) && !onBinance(s.base, d)) { eligibleDays++; if (onBinance(s.base, d + 90)) baseListed++; }
    returns.push(r - cost); dates.push(T0 + (d + 1) * DAY); exposure.push(held.size * w);
  }
  return { returns, dates, exposure, trades, signals, listedWithin90, eligibleDays, baseListed };
};
const toResult = (dates: number[], r: number[], ex: number[], from: number, to: number): BacktestResult => {
  const idx = dates.map((d, i) => (d >= from && d <= to ? i : -1)).filter((i) => i >= 0);
  let e = 1;
  return { dates: idx.map((i) => dates[i]), dailyReturns: idx.map((i) => r[i]), equity: idx.map((i) => (e *= Math.max(0, 1 + r[i]))), grossExposure: idx.map((i) => ex[i]), turnover: 0, trades: 0 };
};
const base = run(1); const stress = run(2);
const btc = (() => { const d: number[] = []; const r: number[] = []; for (let i = 1; i < btcRows.length - 1; i++) { d.push(btcRows[i][0]); r.push(btcRows[i + 1][1] / btcRows[i][1] - 1); } return { d, r }; })();
const fmt = (x: ReturnType<typeof summarize>) => `${x.sharpe.toFixed(2)} ${(x.cagr * 100).toFixed(1)}% dd${(x.maxDrawdown * 100).toFixed(0)}% exp${x.avgExposure.toFixed(2)}`;
console.log(`pairs ${series.length} signals ${base.signals} trades ${base.trades}; signal->Binance listing within 90d ${(100 * base.listedWithin90 / Math.max(1, base.signals)).toFixed(1)}% vs base rate ${(100 * base.baseListed / Math.max(1, base.eligibleDays)).toFixed(1)}%`);
for (const [name, [from, to]] of Object.entries(PERIODS)) {
  const s = summarize(toResult(base.dates, base.returns, base.exposure, from, to));
  const s2 = summarize(toResult(stress.dates, stress.returns, stress.exposure, from, to));
  const b = summarize(toResult(btc.d, btc.r, btc.r.map(() => 1), from, to));
  console.log(`${name}: rule ${fmt(s)} | 2x costs ${fmt(s2)} | BTC hold ${fmt(b)}`);
}
