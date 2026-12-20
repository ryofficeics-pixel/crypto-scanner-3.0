/** Robustness checks for the strategy search. Usage: tsx research/strategies/torture.ts <daily.json> */
import { backtest, PERP_COSTS, SPOT_COSTS, summarize, type BacktestResult, type StrategyParams } from "../../lib/strategies/extreme";
import { evaluate, label, loadPanel, PERIODS } from "./search";

const panel = loadPanel(process.argv[2]);
const base: StrategyParams = { family: "XSMOM", universeSize: 40, minHistory: 60, lookback: 30, skip: 1, holdings: 10, rebalanceDays: 3, absoluteFilter: true, btcFilter: 100, inverseVol: false, longShort: false };
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const row = (name: string, s: ReturnType<typeof summarize>) => console.log(`  ${name.padEnd(44)} Sharpe ${s.sharpe.toFixed(2).padStart(5)} CAGR ${pct(s.cagr).padStart(8)} MaxDD ${pct(s.maxDrawdown).padStart(6)} exp ${s.avgExposure.toFixed(2)}`);

console.log("1) Simple strategies across all periods (spot costs)");
const simple: Record<string, StrategyParams> = {
  "BTC hold": { ...base, family: "BTC_HOLD" },
  ...Object.fromEntries([50, 100, 150, 200].map((l) => [`BTC_TREND sma${l}`, { ...base, family: "BTC_TREND", lookback: l, rebalanceDays: 1 }])),
  "EW top20 btc100": { ...base, family: "EQUAL_WEIGHT", universeSize: 20, rebalanceDays: 7 },
  "PICK XSMOM u40 L30s1 k10 r3 abs btc100": base,
  "XSMOM same, no BTC filter": { ...base, btcFilter: 0 },
  "XSMOM same, r7": { ...base, rebalanceDays: 7 },
  "XSMOM same, u20": { ...base, universeSize: 20 },
};
for (const [name, params] of Object.entries(simple)) {
  for (const [period, range] of Object.entries(PERIODS)) row(`${name} [${period}]`, evaluate(panel, params, SPOT_COSTS, range).summary);
}

console.log("\n2) Cost stress on PICK (holdout)");
row("1x costs", evaluate(panel, base, SPOT_COSTS, PERIODS.HOLDOUT).summary);
row("2x costs", evaluate(panel, base, { ...SPOT_COSTS, tradeCost: SPOT_COSTS.tradeCost * 2 }, PERIODS.HOLDOUT).summary);
row("perp costs incl. long funding", evaluate(panel, base, PERP_COSTS, PERIODS.HOLDOUT).summary);

console.log("\n3) PICK calendar years");
const full = backtest(panel, base, SPOT_COSTS, PERIODS.TRAIN[0], PERIODS.HOLDOUT[1]);
const btc = backtest(panel, { ...base, family: "BTC_HOLD" }, SPOT_COSTS, PERIODS.TRAIN[0], PERIODS.HOLDOUT[1]);
const yearly = (r: BacktestResult) => {
  const out: Record<number, number> = {};
  r.dates.forEach((date, i) => { const y = new Date(date).getUTCFullYear(); out[y] = (out[y] ?? 1) * (1 + r.dailyReturns[i]); });
  return out;
};
const yp = yearly(full), yb = yearly(btc);
for (const y of Object.keys(yp)) console.log(`  ${y}: PICK ${pct(yp[+y] - 1).padStart(8)}  BTC ${pct(yb[+y] - 1).padStart(8)}`);

console.log("\n4) Walk-forward re-selection (choose best TRAILING-3Y Sharpe each year, trade next year) — tests the search itself");
const configs: StrategyParams[] = [];
for (const universeSize of [20, 40]) for (const lookback of [7, 14, 30, 60, 90]) for (const skip of [0, 1]) for (const holdings of [3, 5, 10]) for (const rebalanceDays of [3, 7, 14]) for (const absoluteFilter of [false, true]) for (const btcFilter of [0, 100, 200])
  configs.push({ ...base, universeSize, lookback, skip, holdings, rebalanceDays, absoluteFilter, btcFilter });
for (const lookback of [20, 50, 100, 200]) for (const btcFilter of [0, 100, 200]) for (const universeSize of [20, 40]) configs.push({ ...base, family: "TREND", lookback, btcFilter, universeSize, rebalanceDays: 3 });
for (const lookback of [50, 100, 150, 200]) configs.push({ ...base, family: "BTC_TREND", lookback, rebalanceDays: 1 });
configs.push({ ...base, family: "BTC_HOLD" });
let oosEquity = 1; const oosReturns: number[] = []; const oosDates: number[] = [];
for (let year = 2021; year <= 2026; year++) {
  const trainFrom = Date.UTC(year - 3, 0, 1), trainTo = Date.UTC(year - 1, 11, 31);
  let best = configs[0], bestSharpe = -Infinity;
  for (const params of configs) {
    const s = summarize(backtest(panel, params, SPOT_COSTS, Math.max(trainFrom, Date.UTC(2018, 6, 1)), trainTo)).sharpe;
    if (s > bestSharpe) { bestSharpe = s; best = params; }
  }
  const oos = backtest(panel, best, SPOT_COSTS, Date.UTC(year, 0, 1), Date.UTC(year, 11, 31));
  const s = summarize(oos);
  oos.dailyReturns.forEach((r, i) => { oosEquity *= 1 + r; oosReturns.push(r); oosDates.push(oos.dates[i]); });
  console.log(`  ${year}: chose ${label(best).padEnd(48)} (trailing Sharpe ${bestSharpe.toFixed(2)}) -> OOS Sharpe ${s.sharpe.toFixed(2)} return ${pct(s.totalReturn)}`);
}
const wf = summarize({ dates: oosDates, equity: oosReturns.reduce<number[]>((acc, r) => [...acc, (acc.at(-1) ?? 1) * (1 + r)], []), dailyReturns: oosReturns, turnover: 0, grossExposure: oosReturns.map(() => 1), trades: 0 });
row("Walk-forward OOS 2021-2026", wf);
row("BTC hold 2021-2026", summarize(backtest(panel, { ...base, family: "BTC_HOLD" }, SPOT_COSTS, Date.UTC(2021, 0, 1), PERIODS.HOLDOUT[1])));
row("BTC_TREND sma100 2021-2026", summarize(backtest(panel, { ...base, family: "BTC_TREND", lookback: 100, rebalanceDays: 1 }, SPOT_COSTS, Date.UTC(2021, 0, 1), PERIODS.HOLDOUT[1])));
row("PICK 2021-2026 (in-sample until 2024-06)", summarize(backtest(panel, base, SPOT_COSTS, Date.UTC(2021, 0, 1), PERIODS.HOLDOUT[1])));
