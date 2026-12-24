/**
 * Live funding-carry monitor (research "#1 Funding carry", the only rule of seven that passed the pre-registered test).
 * Rule (lib/strategies/novel.ts carryState): a perp is "on" when its UTC-day funding sum >= 0.09% (avg 0.03%/8h),
 * stays on until the day's sum turns negative. Position idea: spot long + perp short, equal notional (market neutral).
 * Decision support only: no orders, no account data. Per-symbol failures fail closed for that symbol only.
 */
import { fetchJson, MarketDataError, type Fetcher } from "../market/http";
import { carryState, NOVEL_PARAMS } from "./novel";

export const CARRY_VERSION = "carry-1.0.1";
export const CARRY_UNIVERSE = "BTC ETH SOL XRP BNB DOGE ADA AVAX LINK DOT LTC BCH TRX ATOM ETC FIL NEAR UNI AAVE XLM SUI APT ARB OP INJ".split(" ").map((base) => `${base}USDT`);
const DAY = 86_400_000;

export const CARRY_EVIDENCE = {
  dataset: "Binance USD-M funding + daily perp/spot opens, 25 liquid perps (EOS delisted, excluded live), 2019-09 to 2026-11; data.binance.vision",
  costs: "Spot 0.15% + perp 0.10% per side (fee + slippage) on each leg; half notional per leg per unit of capital; max 4 names x 25%",
  rows: [
    { period: "TRAIN 2019-09..2022", sharpe: 6.6, cagr: 0.075, maxDrawdown: 0.009, exposure: 0.4 },
    { period: "VALIDATION 2023..2024-06", sharpe: 9.12, cagr: 0.05, maxDrawdown: 0.003, exposure: 0.56 },
    { period: "HOLDOUT 2024-07..2026-11", sharpe: 1.82, cagr: 0.004, maxDrawdown: 0.003, exposure: 0.12 },
  ],
  stressHoldout: { sharpe: 0.36, cagr: 0.001 },
  trades: 128,
  caveats: [
    "Holdout return is only +0.4%/yr: funding has rarely been high since mid-2024. Below a stablecoin savings rate.",
    "High Sharpe comes from tiny volatility, not large profit. Daily data hides intraday basis spikes.",
    "Not modelled: exchange/counterparty risk, liquidation of the short leg on a squeeze, borrow/transfer frictions.",
    "One implementation fix after the first run (stop daily re-ranking churn); thresholds were not changed.",
  ],
} as const;

export const FAILED_EXPERIMENTS = [
  { name: "#5 Vol-scaled Extreme (40% vol target)", holdout: "Sharpe 0.52, +10.4%/yr, MaxDD 24%", reason: "Below Extreme's 0.55 holdout; no improvement" },
  { name: "#2 Short-squeeze long (OI +15%, drop -10%, funding < 0)", holdout: "Sharpe 0.36, +1.9%/yr", reason: "Negative in train (2022); open-interest history only from 2022" },
  { name: "#4 Correlation kill-switch on alt momentum", holdout: "Sharpe -0.42, -47%/yr, MaxDD 93%", reason: "Worse than plain alt momentum" },
  { name: "#7 Alt trend slots rotate into BTC trend", holdout: "Sharpe 0.00, -10.6%/yr", reason: "Holdout flat-to-negative" },
  { name: "#6 Weekend gap fade (BTC)", holdout: "Sharpe -0.27 spot / -0.58 perp", reason: "Negative after 2022; few trades" },
  { name: "#3 Binance-listing front-run (Gate volume spike)", holdout: "Sharpe -0.47, -51.6%/yr, MaxDD 93%", reason: "Fails even with survivorship bias in its favour; listing hit-rate 2.6% vs 1.2% base" },
] as const;

export interface CarryRow {
  symbol: string;
  ok: boolean;
  source?: "BINANCE" | "GATE";
  on?: boolean;
  /** False when the available history holds neither an entry nor an exit day: `on` is then only the default. */
  stateKnown?: boolean;
  since?: string | null;
  lastDay?: string;
  lastDayFunding?: number;
  avg7d?: number;
  error?: string;
}

export interface CarrySignal {
  version: string;
  asOf: string;
  rows: CarryRow[];
  picks: string[];
  evidence: typeof CARRY_EVIDENCE;
  failed: typeof FAILED_EXPERIMENTS;
}

/** Exchange settlement timestamps drift by milliseconds up to a second (e.g. 00:00:00.005): snap to the minute. */
const MINUTE = 60_000;

/** Sum settlements into UTC-day buckets (settlement at 00:00 belongs to the previous day). Only complete days before `now`'s day. */
export function dailyFunding(settlements: Array<{ time: number; rate: number }>, now: number): Array<{ day: number; sum: number }> {
  const today = Math.floor(now / DAY) * DAY;
  const buckets = new Map<number, number>();
  for (const { time, rate } of settlements) {
    if (!Number.isFinite(time) || !Number.isFinite(rate)) continue;
    const day = Math.floor((Math.round(time / MINUTE) * MINUTE - 1) / DAY) * DAY;
    if (day >= today) continue;
    buckets.set(day, (buckets.get(day) ?? 0) + rate);
  }
  return [...buckets].map(([day, sum]) => ({ day, sum })).sort((a, b) => a.day - b.day);
}

export function evaluateCarry(symbol: string, history: Array<{ day: number; sum: number }>, now: number, source: "BINANCE" | "GATE"): CarryRow {
  // Never bridge a missing day: use only the unbroken run that ends at the latest day.
  let start = history.length - 1;
  while (start > 0 && history[start].day - history[start - 1].day === DAY) start--;
  const days = history.slice(Math.max(0, start));
  if (days.length < 3) throw new MarketDataError(`${symbol}: ${history.length < 3 ? "not enough funding history" : "funding history has a recent gap"}`, "Carry", "validation");
  const last = days.at(-1)!;
  if (Math.floor(now / DAY) * DAY - last.day > 2 * DAY) throw new MarketDataError(`${symbol}: funding data is stale`, "Carry", "validation");
  let on = false;
  let stateKnown = false;
  let since: number | null = null;
  for (const { day, sum } of days) {
    const next = carryState(sum, on);
    if (next && !on) since = day;
    on = next;
    if (sum >= NOVEL_PARAMS.carry.enter || sum < NOVEL_PARAMS.carry.exit) stateKnown = true;
  }
  const recent = days.slice(-7);
  return { symbol, ok: true, source, on, stateKnown, since: on && since !== null ? new Date(since).toISOString().slice(0, 10) : null, lastDay: new Date(last.day).toISOString().slice(0, 10), lastDayFunding: last.sum, avg7d: recent.reduce((s, d) => s + d.sum, 0) / recent.length };
}

/** Entry can be months old, so request the longest history (Binance ~333 days at 8h; Gate serves about 30). */
const HISTORY_LIMIT = 1_000;

async function settlements(symbol: string, fetcher: Fetcher): Promise<{ source: "BINANCE" | "GATE"; list: Array<{ time: number; rate: number }> }> {
  try {
    const payload = await fetchJson(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${symbol}&limit=${HISTORY_LIMIT}`, { source: "Binance funding", timeoutMs: 5_000, retries: 0, fetcher });
    if (Array.isArray(payload) && payload.length > 0) return { source: "BINANCE", list: payload.map((row: { fundingTime?: unknown; fundingRate?: unknown }) => ({ time: Number(row.fundingTime), rate: Number(row.fundingRate) })) };
  } catch { /* Binance unreachable or symbol missing: fall back to Gate, labelled. */ }
  const payload = await fetchJson(`https://api.gateio.ws/api/v4/futures/usdt/funding_rate?contract=${symbol.replace(/USDT$/, "_USDT")}&limit=${HISTORY_LIMIT}`, { source: "Gate funding", timeoutMs: 5_000, retries: 1, fetcher });
  if (!Array.isArray(payload)) throw new MarketDataError(`${symbol}: Gate funding payload malformed`, "Carry", "malformed");
  return { source: "GATE", list: payload.map((row: { t?: unknown; r?: unknown }) => ({ time: Number(row.t) * 1000, rate: Number(row.r) })) };
}

export async function getCarrySignal(fetcher: Fetcher = fetch, now = Date.now()): Promise<CarrySignal> {
  const rows: CarryRow[] = [];
  // Bounded concurrency: 5 at a time.
  for (let i = 0; i < CARRY_UNIVERSE.length; i += 5) {
    rows.push(...await Promise.all(CARRY_UNIVERSE.slice(i, i + 5).map(async (symbol): Promise<CarryRow> => {
      try {
        const { source, list } = await settlements(symbol, fetcher);
        // The oldest day is usually cut by the request limit: a partial sum is not a day.
        return evaluateCarry(symbol, dailyFunding(list, now).slice(1), now, source);
      } catch (error) {
        return { symbol, ok: false, error: error instanceof Error ? error.message : "unavailable" };
      }
    })));
  }
  const ok = rows.filter((row) => row.ok);
  if (ok.length < CARRY_UNIVERSE.length / 2) throw new MarketDataError(`Funding data unavailable for ${rows.length - ok.length}/${rows.length} perps`, "Carry", "network");
  const picks = ok.filter((row) => row.on).sort((a, b) => (b.lastDayFunding ?? 0) - (a.lastDayFunding ?? 0) || a.symbol.localeCompare(b.symbol)).slice(0, Math.round(1 / NOVEL_PARAMS.carry.maxWeight)).map((row) => row.symbol);
  return { version: CARRY_VERSION, asOf: new Date(now).toISOString(), rows, picks, evidence: CARRY_EVIDENCE, failed: FAILED_EXPERIMENTS };
}
