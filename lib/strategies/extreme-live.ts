import { fetchJson, MarketDataError, type Fetcher } from "../market/http";
import { backtest, buildPanel, summarize, targetWeights, type DailyBar, type StrategyParams } from "./extreme";
import { parseHoldings } from "../scan/holdings";
import { toGatePair } from "../market/gate-spot";

/**
 * "Extreme" strategy (UI label requested by the user): BTC 100-day trend filter.
 * Chosen by the research protocol in docs/research/EXTREME_STRATEGY.md: the only family positive in
 * TRAIN, VALIDATION and HOLDOUT. Complex momentum rotations scored higher in-sample but failed the holdout.
 */
export const EXTREME_VERSION = "extreme-1.1.0";
export const EXTREME_PARAMS: StrategyParams = {
  family: "BTC_TREND", lookback: 100, longShort: false, rebalanceDays: 1,
  universeSize: 1, minHistory: 101, skip: 0, holdings: 1, absoluteFilter: false, btcFilter: 0, inverseVol: false,
};
/** Aggressive perpetual variant: short BTC below the line instead of cash. Larger drawdowns. */
export const EXTREME_PERP_PARAMS: StrategyParams = { ...EXTREME_PARAMS, longShort: true };

export interface PeriodStats { sharpe: number; cagr: number; maxDrawdown: number }
export interface ExtremeEvidence {
  dataset: string;
  trials: { spot: number; perp: number };
  periods: { TRAIN: string; VALIDATION: string; HOLDOUT: string };
  rows: Array<{ name: string; role: "selected" | "variant" | "baseline" | "rejected"; TRAIN: PeriodStats; VALIDATION: PeriodStats; HOLDOUT: PeriodStats }>;
  notes: string[];
}

/** Frozen output of research/strategies/{search,torture}.ts run on 2026-12-20 (daily, Binance spot, 154 pairs incl. delisted). */
export const EXTREME_EVIDENCE: ExtremeEvidence = {
  dataset: "Binance spot daily candles 2017-08 to 2026-12-19, 154 USDT pairs including delisted (e.g. LUNA, FTT, SRM, WAVES, XMR, UST excluded as stable)",
  trials: { spot: 2543, perp: 5068 },
  periods: { TRAIN: "2018-07-01 to 2022-12-31", VALIDATION: "2023-01-01 to 2024-06-30", HOLDOUT: "2024-07-01 to 2026-12-19" },
  rows: [
    { name: "Extreme: BTC > SMA100 → long BTC, else cash (spot)", role: "selected", TRAIN: { sharpe: 1.19, cagr: 0.581, maxDrawdown: 0.388 }, VALIDATION: { sharpe: 1.49, cagr: 0.767, maxDrawdown: 0.27 }, HOLDOUT: { sharpe: 0.55, cagr: 0.121, maxDrawdown: 0.249 } },
    { name: "Aggressive perp variant: long above / short below SMA100", role: "variant", TRAIN: { sharpe: 0.86, cagr: 0.442, maxDrawdown: 0.644 }, VALIDATION: { sharpe: 0.57, cagr: 0.175, maxDrawdown: 0.456 }, HOLDOUT: { sharpe: 0.58, cagr: 0.179, maxDrawdown: 0.394 } },
    { name: "BTC buy & hold", role: "baseline", TRAIN: { sharpe: 0.66, cagr: 0.237, maxDrawdown: 0.766 }, VALIDATION: { sharpe: 2.06, cagr: 1.386, maxDrawdown: 0.201 }, HOLDOUT: { sharpe: -0.04, cagr: -0.122, maxDrawdown: 0.654 } },
    { name: "Equal-weight top-20 alts, weekly", role: "baseline", TRAIN: { sharpe: 0.4, cagr: -0.078, maxDrawdown: 0.872 }, VALIDATION: { sharpe: 0.87, cagr: 0.426, maxDrawdown: 0.469 }, HOLDOUT: { sharpe: -0.24, cagr: -0.341, maxDrawdown: 0.838 } },
    { name: "Search winner (rejected): momentum rotation top-10 of 40, 30d, BTC filter", role: "rejected", TRAIN: { sharpe: 1.95, cagr: 1.847, maxDrawdown: 0.393 }, VALIDATION: { sharpe: 0.95, cagr: 0.532, maxDrawdown: 0.466 }, HOLDOUT: { sharpe: 0.24, cagr: -0.025, maxDrawdown: 0.542 } },
  ],
  notes: [
    "Costs: 0.10% fee + 0.05% slippage per side (spot); perps 0.05% + 0.05% and 0.03%/day funding paid on longs, never credited to shorts.",
    "Signal at the daily close (00:00 UTC), executed at the next daily open. About 12 switches per year.",
    "Holdout Sharpe 0.55 is modest and the sample is short (~2.5 years). Past results do not promise future returns.",
    "The momentum rotation's in-sample edge came from the 2020-2021 altcoin bubble; walk-forward re-selection failed in 2022 and 2025.",
  ],
};

export type ExtremeState = "LONG" | "CASH" | "SHORT";

export interface ExtremeSignal {
  version: string;
  asOf: string;
  btcClose: number;
  sma100: number;
  distancePct: number;
  spot: { state: ExtremeState; since: string; daysInState: number };
  perp: { state: ExtremeState; since: string; daysInState: number };
  recentSwitches: Array<{ date: string; state: ExtremeState }>;
  nextDecision: string;
  evidence: ExtremeEvidence;
  /** Pinned holdings under the same rule (selected on BTC; not validated per coin). Per-holding failures fail closed individually. */
  holdings: HoldingTrend[];
}

const DAY = 86_400_000;
const URL_BTC_DAILY = "https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=400";

export function parseDailyRow(row: unknown): DailyBar | null {
  if (!Array.isArray(row) || row.length < 8) return null;
  const [openTime, open, high, low, close, , closeTime, quoteVolume] = row.map(Number);
  if (![openTime, open, high, low, close, closeTime, quoteVolume].every(Number.isFinite)) return null;
  if (open <= 0 || close <= 0 || high < Math.max(open, close) || low > Math.min(open, close)) return null;
  return { openTime, open, high, low, close, quoteVolume };
}

function stateOf(weight: number | undefined): ExtremeState {
  return weight && weight > 0 ? "LONG" : weight && weight < 0 ? "SHORT" : "CASH";
}

export interface TrendState {
  asOf: string;
  close: number;
  sma100: number;
  distancePct: number;
  spot: { state: ExtremeState; since: string; daysInState: number };
  perp: { state: ExtremeState; since: string; daysInState: number };
  recentSwitches: Array<{ date: string; state: ExtremeState }>;
  nextDecision: string;
}

/** Apply the Extreme rule to any symbol's completed daily bars. Fails closed on stale, gapped or short data. */
export function computeTrendState(symbol: string, bars: DailyBar[], now: number): TrendState {
  const completed = bars.filter((bar) => bar.openTime + DAY <= now).sort((a, b) => a.openTime - b.openTime);
  for (let i = 1; i < completed.length; i++) {
    if (completed[i].openTime - completed[i - 1].openTime !== DAY) throw new MarketDataError(`${symbol} daily candles have a gap`, "Extreme", "validation");
  }
  if (completed.length < EXTREME_PARAMS.lookback + 2) throw new MarketDataError(`Not enough ${symbol} daily history for SMA100`, "Extreme", "validation");
  const last = completed.at(-1)!;
  if (now - (last.openTime + DAY) > 2 * DAY) throw new MarketDataError(`${symbol} daily data is stale`, "Extreme", "validation");

  const panel = buildPanel({ [symbol]: completed });
  const index = 0;
  const d = panel.dates.length - 1;
  const spotStates: ExtremeState[] = [];
  const perpStates: ExtremeState[] = [];
  const first = EXTREME_PARAMS.lookback - 1;
  for (let i = first; i <= d; i++) {
    spotStates.push(stateOf(targetWeights(panel, i, EXTREME_PARAMS, index).get(index)));
    perpStates.push(stateOf(targetWeights(panel, i, EXTREME_PERP_PARAMS, index).get(index)));
  }
  const since = (states: ExtremeState[]) => {
    let k = states.length - 1;
    while (k > 0 && states[k - 1] === states[k]) k--;
    return { state: states.at(-1)!, since: new Date(panel.dates[first + k]).toISOString().slice(0, 10), daysInState: states.length - k };
  };
  const switches: TrendState["recentSwitches"] = [];
  for (let k = spotStates.length - 1; k > 0 && switches.length < 6; k--) {
    if (spotStates[k] !== spotStates[k - 1]) switches.push({ date: new Date(panel.dates[first + k]).toISOString().slice(0, 10), state: spotStates[k] });
  }
  const closes = completed.slice(-EXTREME_PARAMS.lookback).map((bar) => bar.close);
  const sma = closes.reduce((sum, value) => sum + value, 0) / closes.length;
  return {
    asOf: new Date(last.openTime + DAY).toISOString(),
    close: last.close,
    sma100: sma,
    distancePct: (last.close / sma - 1) * 100,
    spot: since(spotStates),
    perp: since(perpStates),
    recentSwitches: switches,
    nextDecision: new Date(last.openTime + 2 * DAY).toISOString(),
  };
}

/** Compute the live signal from completed daily BTC bars. Fails closed on stale or insufficient data. */
export function computeExtremeSignal(bars: DailyBar[], now: number): ExtremeSignal {
  const state = computeTrendState("BTCUSDT", bars, now);
  return {
    version: EXTREME_VERSION,
    asOf: state.asOf,
    btcClose: state.close,
    sma100: state.sma100,
    distancePct: state.distancePct,
    spot: state.spot,
    perp: state.perp,
    recentSwitches: state.recentSwitches,
    nextDecision: state.nextDecision,
    evidence: EXTREME_EVIDENCE,
    holdings: [],
  };
}

export interface HoldingHistory {
  days: number;
  from: string;
  ruleReturn: number;
  ruleMaxDrawdown: number;
  holdReturn: number;
  holdMaxDrawdown: number;
  tradeCost: number;
}

export type HoldingTrend =
  | ({ symbol: string; ok: true; venue: "BINANCE" | "GATE"; history: HoldingHistory | null } & TrendState)
  | { symbol: string; ok: false; error: string };

/** Spot fee + slippage per side by venue (Gate pair fee 0.20%). */
const VENUE_COST = { BINANCE: 0.0015, GATE: 0.0025 } as const;

/**
 * In-sample replay of the rule on one holding vs buy & hold. NOT validated: the rule was selected on BTC,
 * holding histories are short, and these numbers were not used to choose anything.
 */
export function holdingHistory(symbol: string, bars: DailyBar[], now: number, venue: "BINANCE" | "GATE"): HoldingHistory | null {
  const completed = bars.filter((bar) => bar.openTime + DAY <= now);
  if (completed.length < EXTREME_PARAMS.lookback + 30) return null;
  const panel = buildPanel({ [symbol]: completed });
  const costs = { tradeCost: VENUE_COST[venue], longFundingPerDay: 0 };
  const from = panel.dates[EXTREME_PARAMS.lookback];
  const to = panel.dates.at(-1)!;
  // backtest() looks up the regime series by the name BTCUSDT; alias the holding for a single-asset replay.
  const aliased = { ...panel, symbols: ["BTCUSDT"] };
  const rule = summarize(backtest(aliased, EXTREME_PARAMS, costs, from, to));
  const hold = summarize(backtest(aliased, { ...EXTREME_PARAMS, family: "BTC_HOLD" }, costs, from, to));
  return { days: rule.days, from: new Date(from).toISOString().slice(0, 10), ruleReturn: rule.totalReturn, ruleMaxDrawdown: rule.maxDrawdown, holdReturn: hold.totalReturn, holdMaxDrawdown: hold.maxDrawdown, tradeCost: costs.tradeCost };
}

export function parseGateDailyRow(row: unknown): DailyBar | null {
  if (!Array.isArray(row) || row.length < 8 || String(row[7]) !== "true") return null;
  const [t, quote, close, high, low, open] = row.map(Number);
  if (![t, quote, close, high, low, open].every(Number.isFinite) || open <= 0 || close <= 0) return null;
  if (high < Math.max(open, close) || low > Math.min(open, close)) return null;
  return { openTime: t * 1_000, open, high, low, close, quoteVolume: quote };
}

async function holdingBars(symbol: string, fetcher: Fetcher): Promise<{ venue: "BINANCE" | "GATE"; bars: DailyBar[] }> {
  try {
    const payload = await fetchJson(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=1d&limit=1000`, { source: `Binance ${symbol} daily`, timeoutMs: 6_000, retries: 0, fetcher });
    if (Array.isArray(payload) && payload.length > 0) return { venue: "BINANCE", bars: payload.map(parseDailyRow).filter((bar): bar is DailyBar => bar !== null) };
  } catch (error) {
    // Not listed on Binance spot (HTTP 400 invalid symbol) or unavailable: use Gate spot, labelled as such.
    if (!(error instanceof MarketDataError) || (error.category !== "http_4xx" && error.category !== "malformed")) throw error;
  }
  const payload = await fetchJson(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${toGatePair(symbol)}&interval=1d&limit=1000`, { source: "Gate spot daily", timeoutMs: 6_000, retries: 1, fetcher });
  if (!Array.isArray(payload)) throw new MarketDataError(`Gate ${symbol} daily payload was not an array`, "Extreme", "malformed");
  return { venue: "GATE", bars: payload.map(parseGateDailyRow).filter((bar): bar is DailyBar => bar !== null) };
}

export async function getHoldingTrends(holdings: string[], fetcher: Fetcher = fetch, now = Date.now()): Promise<HoldingTrend[]> {
  return Promise.all(holdings.map(async (symbol): Promise<HoldingTrend> => {
    try {
      const { venue, bars } = await holdingBars(symbol, fetcher);
      return { symbol, ok: true, venue, ...computeTrendState(symbol, bars, now), history: holdingHistory(symbol, bars, now, venue) };
    } catch (error) {
      return { symbol, ok: false, error: error instanceof Error ? error.message : "unavailable" };
    }
  }));
}

export async function getExtremeSignal(fetcher: Fetcher = fetch, now = Date.now(), holdings?: string[]): Promise<ExtremeSignal> {
  const payload = await fetchJson(URL_BTC_DAILY, { source: "Binance BTC daily", timeoutMs: 6_000, retries: 1, fetcher });
  if (!Array.isArray(payload)) throw new MarketDataError("BTC daily payload was not an array", "Extreme", "malformed");
  const bars = payload.map(parseDailyRow).filter((bar): bar is DailyBar => bar !== null);
  const signal = computeExtremeSignal(bars, now);
  signal.holdings = await getHoldingTrends(holdings ?? parseHoldings(), fetcher, now);
  return signal;
}
