/**
 * "Extreme" strategy family: daily, portfolio-level rules on liquid USDT pairs.
 * Pure functions shared by research (research/strategies/*) and production (/api/extreme).
 * Signals use only data up to and including the decision day's close; execution is at the next open.
 */

export interface DailyBar {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  quoteVolume: number;
}

export type StrategyFamily = "XSMOM" | "TREND" | "REVERSAL" | "BTC_TREND" | "EQUAL_WEIGHT" | "BTC_HOLD";

export interface StrategyParams {
  family: StrategyFamily;
  /** Universe: top-N by trailing 30-day average quote volume among eligible pairs (point-in-time). */
  universeSize: number;
  /** Minimum continuous history (days) for eligibility. */
  minHistory: number;
  /** Momentum / trend lookback (days). */
  lookback: number;
  /** Days skipped at the end of the momentum window (short-term reversal guard). */
  skip: number;
  /** Number of long (and, if longShort, short) holdings. */
  holdings: number;
  /** Rebalance every N days. */
  rebalanceDays: number;
  /** Require positive own momentum for longs (dual momentum). */
  absoluteFilter: boolean;
  /** BTC regime filter: hold longs only while BTC close > SMA(n). 0 = off. */
  btcFilter: number;
  /** Inverse 30-day volatility weights instead of equal weights. */
  inverseVol: boolean;
  /** Long/short (perpetuals) instead of long-only (spot). */
  longShort: boolean;
}

export interface Panel {
  dates: number[];
  symbols: string[];
  open: Float64Array[];
  close: Float64Array[];
  quoteVolume: Float64Array[];
}

const DAY = 86_400_000;

/** Align per-symbol daily bars on a common UTC day index. Missing days are NaN (never filled). */
export function buildPanel(series: Record<string, DailyBar[]>): Panel {
  const symbols = Object.keys(series).filter((symbol) => series[symbol].length > 0).sort();
  let first = Infinity;
  let last = -Infinity;
  for (const symbol of symbols) {
    first = Math.min(first, series[symbol][0].openTime);
    last = Math.max(last, series[symbol].at(-1)!.openTime);
  }
  const days = symbols.length ? Math.round((last - first) / DAY) + 1 : 0;
  const dates = Array.from({ length: days }, (_, index) => first + index * DAY);
  const make = () => symbols.map(() => new Float64Array(days).fill(NaN));
  const open = make();
  const close = make();
  const quoteVolume = make();
  symbols.forEach((symbol, s) => {
    for (const bar of series[symbol]) {
      const d = Math.round((bar.openTime - first) / DAY);
      if (d < 0 || d >= days) continue;
      if (!(bar.open > 0 && bar.close > 0 && Number.isFinite(bar.quoteVolume))) continue;
      open[s][d] = bar.open;
      close[s][d] = bar.close;
      quoteVolume[s][d] = bar.quoteVolume;
    }
  });
  return { dates, symbols, open, close, quoteVolume };
}

/** Continuous valid closes ending at day d (inclusive). */
export function runLength(values: Float64Array, d: number, cap: number): number {
  let n = 0;
  for (let i = d; i >= 0 && n < cap; i--) {
    if (!Number.isFinite(values[i])) break;
    n++;
  }
  return n;
}

export function mean(values: Float64Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i <= to; i++) sum += values[i];
  return sum / (to - from + 1);
}

export function volatility(close: Float64Array, d: number, window = 30): number {
  let sum = 0;
  let sq = 0;
  for (let i = d - window + 1; i <= d; i++) {
    const r = Math.log(close[i] / close[i - 1]);
    sum += r;
    sq += r * r;
  }
  const m = sum / window;
  return Math.sqrt(Math.max(1e-12, sq / window - m * m));
}

export interface UniverseMember { index: number; symbol: string; avgQuoteVolume: number }

export function universeAt(panel: Panel, d: number, size: number, minHistory: number, excluded: Set<string> = new Set()): UniverseMember[] {
  const need = Math.max(minHistory, 31);
  const members: UniverseMember[] = [];
  panel.symbols.forEach((symbol, s) => {
    if (excluded.has(symbol)) return;
    if (runLength(panel.close[s], d, need) < need) return;
    members.push({ index: s, symbol, avgQuoteVolume: mean(panel.quoteVolume[s], d - 29, d) });
  });
  return members.sort((a, b) => b.avgQuoteVolume - a.avgQuoteVolume).slice(0, size);
}

/** Target weights (fraction of equity, negative = short) decided at the close of day d. */
export function targetWeights(panel: Panel, d: number, params: StrategyParams, btcIndex: number): Map<number, number> {
  const weights = new Map<number, number>();
  const minHistory = Math.max(params.minHistory, params.lookback + params.skip + 2, params.btcFilter + 1, 32);
  const btcClose = btcIndex >= 0 ? panel.close[btcIndex] : null;

  let riskOn = true;
  if (params.btcFilter > 0) {
    if (!btcClose || runLength(btcClose, d, params.btcFilter) < params.btcFilter) riskOn = false;
    else riskOn = btcClose[d] > mean(btcClose, d - params.btcFilter + 1, d);
  }

  if (params.family === "BTC_HOLD") {
    if (btcClose && Number.isFinite(btcClose[d])) weights.set(btcIndex, 1);
    return weights;
  }
  if (params.family === "BTC_TREND") {
    if (btcClose && runLength(btcClose, d, params.lookback) >= params.lookback && btcClose[d] > mean(btcClose, d - params.lookback + 1, d)) weights.set(btcIndex, 1);
    else if (params.longShort && btcClose && runLength(btcClose, d, params.lookback) >= params.lookback) weights.set(btcIndex, -1);
    return weights;
  }

  const universe = universeAt(panel, d, params.universeSize, minHistory);
  if (universe.length === 0) return weights;

  if (params.family === "EQUAL_WEIGHT") {
    if (riskOn) for (const member of universe) weights.set(member.index, 1 / universe.length);
    return weights;
  }

  const scored = universe.map((member) => {
    const c = panel.close[member.index];
    const end = d - params.skip;
    const momentum = c[end] / c[end - params.lookback] - 1;
    const sma = mean(c, d - params.lookback + 1, d);
    return { ...member, momentum, aboveTrend: c[d] > sma, vol: volatility(c, d) };
  }).filter((item) => Number.isFinite(item.momentum) && Number.isFinite(item.vol));

  let longs: typeof scored = [];
  let shorts: typeof scored = [];
  if (params.family === "XSMOM") {
    const ranked = [...scored].sort((a, b) => b.momentum - a.momentum || a.symbol.localeCompare(b.symbol));
    longs = ranked.slice(0, params.holdings);
    if (params.absoluteFilter) longs = longs.filter((item) => item.momentum > 0);
    if (params.longShort) {
      shorts = ranked.slice(-params.holdings).reverse();
      if (params.absoluteFilter) shorts = shorts.filter((item) => item.momentum < 0);
      shorts = shorts.filter((item) => !longs.includes(item));
    }
  } else if (params.family === "TREND") {
    longs = scored.filter((item) => item.aboveTrend && (!params.absoluteFilter || item.momentum > 0));
    if (params.longShort) shorts = scored.filter((item) => !item.aboveTrend && (!params.absoluteFilter || item.momentum < 0));
  } else if (params.family === "REVERSAL") {
    const ranked = [...scored].sort((a, b) => a.momentum - b.momentum || a.symbol.localeCompare(b.symbol));
    longs = ranked.slice(0, params.holdings);
    if (params.longShort) shorts = ranked.slice(-params.holdings);
  }
  if (!riskOn) longs = [];

  // Slot sizing: each side gets at most 1/slots per name, so partial books keep cash instead of concentrating.
  const slots = params.family === "TREND" ? scored.length : params.holdings;
  const sideBudget = params.longShort ? 0.5 : 1;
  const assign = (items: typeof scored, sign: 1 | -1) => {
    if (items.length === 0) return;
    if (params.inverseVol) {
      const inv = items.map((item) => 1 / item.vol);
      const avgInv = inv.reduce((sum, value) => sum + value, 0) / items.length;
      items.forEach((item, i) => weights.set(item.index, sign * sideBudget * (inv[i] / avgInv) / Math.max(slots, items.length)));
    } else {
      for (const item of items) weights.set(item.index, sign * sideBudget / Math.max(slots, items.length));
    }
  };
  assign(longs, 1);
  assign(shorts, -1);
  return weights;
}

export interface CostAssumptions {
  /** Fee + slippage per unit of turnover (one side). */
  tradeCost: number;
  /** Daily funding paid per unit of long perp exposure (shorts are never credited). */
  longFundingPerDay: number;
}

export const SPOT_COSTS: CostAssumptions = { tradeCost: 0.0015, longFundingPerDay: 0 };
/** Perp taker 0.05% + slippage 0.05%; funding 0.01%/8h paid by longs (typical positive regime). */
export const PERP_COSTS: CostAssumptions = { tradeCost: 0.001, longFundingPerDay: 0.0003 };

export interface BacktestResult {
  dates: number[];
  equity: number[];
  dailyReturns: number[];
  turnover: number;
  grossExposure: number[];
  trades: number;
}

/**
 * Daily backtest. Decision at close d, trade at open d+1, hold open-to-open with weight drift.
 * A position whose next open is missing (delisting) exits at that day's close and is not re-entered until eligible.
 */
/** Custom decision rule: target weights at the close of day d given current (drifted) holdings. */
export type WeightFn = (panel: Panel, d: number, current: Map<number, number>) => Map<number, number>;

export function backtest(panel: Panel, params: StrategyParams, costs: CostAssumptions, from: number, to: number, weightFn?: WeightFn): BacktestResult {
  const btcIndex = panel.symbols.indexOf("BTCUSDT");
  let holdings = new Map<number, number>();
  let equity = 1;
  const result: BacktestResult = { dates: [], equity: [], dailyReturns: [], turnover: 0, grossExposure: [], trades: 0 };
  const start = panel.dates.findIndex((date) => date >= from);
  let end = panel.dates.length - 1;
  while (end > 0 && panel.dates[end] > to) end--;
  if (start < 1) throw new Error("backtest start too early for warm-up");
  let sinceRebalance = Infinity;
  for (let d = start; d < end - 1; d++) {
    // Decide at close d.
    let cost = 0;
    if (sinceRebalance >= params.rebalanceDays) {
      const target = weightFn ? weightFn(panel, d, holdings) : targetWeights(panel, d, params, btcIndex);
      const keys = new Set([...holdings.keys(), ...target.keys()]);
      let turnover = 0;
      for (const key of keys) {
        const delta = Math.abs((target.get(key) ?? 0) - (holdings.get(key) ?? 0));
        if (delta > 1e-9) result.trades++;
        turnover += delta;
      }
      cost = turnover * costs.tradeCost;
      result.turnover += turnover;
      holdings = target;
      sinceRebalance = 0;
    }
    sinceRebalance++;
    // Hold from open d+1 to open d+2.
    let portfolioReturn = 0;
    let funding = 0;
    const next = new Map<number, number>();
    for (const [s, weight] of holdings) {
      const entry = panel.open[s][d + 1];
      let exit = panel.open[s][d + 2];
      let delisted = false;
      if (!Number.isFinite(entry)) continue; // cannot trade: treated as cash
      if (!Number.isFinite(exit)) { exit = panel.close[s][d + 1]; delisted = true; }
      if (!Number.isFinite(exit)) { exit = entry; delisted = true; }
      const r = exit / entry - 1;
      portfolioReturn += weight * r;
      if (weight > 0) funding += weight * costs.longFundingPerDay;
      if (!delisted) next.set(s, weight * (1 + r));
      else cost += Math.abs(weight * (1 + r)) * costs.tradeCost;
    }
    const dayReturn = portfolioReturn - funding - cost;
    const growth = 1 + portfolioReturn;
    holdings = new Map([...next].map(([s, value]) => [s, growth > 0 ? value / growth : 0]));
    equity *= Math.max(0, 1 + dayReturn);
    result.dates.push(panel.dates[d + 1]);
    result.equity.push(equity);
    result.dailyReturns.push(dayReturn);
    result.grossExposure.push([...holdings.values()].reduce((sum, w) => sum + Math.abs(w), 0));
    if (equity <= 0) break;
  }
  return result;
}

export interface PerformanceSummary {
  days: number;
  totalReturn: number;
  cagr: number;
  volatility: number;
  sharpe: number;
  sortino: number;
  maxDrawdown: number;
  calmar: number;
  avgExposure: number;
  annualTurnover: number;
}

export function summarize(result: BacktestResult): PerformanceSummary {
  const r = result.dailyReturns;
  const n = r.length;
  if (n < 2) return { days: n, totalReturn: 0, cagr: 0, volatility: 0, sharpe: 0, sortino: 0, maxDrawdown: 0, calmar: 0, avgExposure: 0, annualTurnover: 0 };
  const m = r.reduce((sum, value) => sum + value, 0) / n;
  const sd = Math.sqrt(r.reduce((sum, value) => sum + (value - m) ** 2, 0) / (n - 1));
  const downside = Math.sqrt(r.reduce((sum, value) => sum + Math.min(0, value) ** 2, 0) / n);
  let peak = 1;
  let maxDrawdown = 0;
  for (const e of result.equity) { peak = Math.max(peak, e); maxDrawdown = Math.max(maxDrawdown, 1 - e / peak); }
  const final = result.equity.at(-1) ?? 1;
  const cagr = final > 0 ? final ** (365 / n) - 1 : -1;
  return {
    days: n,
    totalReturn: final - 1,
    cagr,
    volatility: sd * Math.sqrt(365),
    sharpe: sd > 0 ? (m / sd) * Math.sqrt(365) : 0,
    sortino: downside > 0 ? (m / downside) * Math.sqrt(365) : 0,
    maxDrawdown,
    calmar: maxDrawdown > 0 ? cagr / maxDrawdown : 0,
    avgExposure: result.grossExposure.reduce((sum, value) => sum + value, 0) / n,
    annualTurnover: result.turnover / (n / 365),
  };
}
