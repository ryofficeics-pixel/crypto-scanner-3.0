import { emaSeries } from "@/lib/indicators";
import { rankCandidates } from "@/lib/market/candidates";
import { computeMarketContext, scanPerpetual, scanSymbol, type EvidenceFamilies, type ScanResult, type SignalRules } from "@/lib/scoring";
import { btcRegimeFromDaily, dailyFromIntraday } from "@/lib/analytics/btc-regime";
import { toFundingSignal } from "@/lib/scan/run-scan";
import { atrSeries } from "@/lib/analytics/volatility";
import type { MarketTicker } from "@/lib/market/types";
import { endIndex, fundingAt, tickerAt, windowAt, type Dataset } from "./data";
import { breakdown, computeMetrics, type BacktestMetrics } from "./metrics";
import {
  DEFAULT_FUTURES_SIMULATION_CONFIG, DEFAULT_SIMULATION_CONFIG, simulatePortfolio, simulateTrade,
  type PortfolioConfig, type SignalPlan, type SimulatedTrade, type SimulationConfig,
} from "./simulator";

export interface RunnerConfig {
  stepHours: number;
  warmupDays: number;
  deepScanCount: number;
  portfolio: PortfolioConfig;
  simulation?: SimulationConfig;
  seed: string;
  /** Families to ablate one at a time (each produces a separate variant). */
  ablations: Array<keyof EvidenceFamilies>;
  /** Fraction boundaries for TRAIN / VALIDATION / TEST (holdout). */
  splits: { train: number; validation: number };
  folds: number;
  /** Signal rule set under test; omitted = production defaultRules(marketType). */
  rules?: Partial<SignalRules>;
}

export interface VariantReport {
  name: string;
  metrics: BacktestMetrics;
  bySplit: Record<string, BacktestMetrics>;
  folds: Array<{ start: string; end: string; metrics: BacktestMetrics }>;
  purgedAtSplitBoundaries: number;
}

export interface RunnerReport {
  period: { start: number; end: number; firstSignalTime: number };
  marketType: Dataset["marketType"];
  exchange: string;
  symbols: string[];
  simulation: SimulationConfig;
  production: VariantReport & { breakdowns: Record<string, unknown> };
  stress: Record<string, BacktestMetrics>;
  ablations: Record<string, BacktestMetrics>;
  baselines: Record<string, BacktestMetrics | { returnPct: number; note: string }>;
  trades: SimulatedTrade[];
  notes: string[];
}

export type Decision = { time: number; symbol: string; result: ScanResult; h1End: number };

function interval(events: { time: number }[]): number | null {
  if (events.length < 2) return null;
  const hours = (events.at(-1)!.time - events.at(-2)!.time) / 3_600_000;
  return hours > 0 ? Math.round(hours) : null;
}

/** Generate point-in-time decisions. Every input window ends at or before the decision time. */
export function generateDecisions(dataset: Dataset, config: RunnerConfig, ablate: Array<keyof EvidenceFamilies> = []): Decision[] {
  const decisions: Decision[] = [];
  const stepMs = config.stepHours * 3_600_000;
  const firstSignalTime = dataset.start + config.warmupDays * 86_400_000;
  const btc = dataset.series.get("BTCUSDT") ?? null;
  // BTC daily candles from completed 1h candles (complete UTC days only), for the point-in-time regime gate.
  const btcDaily = btc ? dailyFromIntraday(btc.h1, 3_600_000) : [];
  for (let time = firstSignalTime; time <= dataset.end; time += stepMs) {
    const available: Array<{ ticker: MarketTicker; symbol: string }> = [];
    for (const [symbol, series] of dataset.series) {
      if (endIndex(series.h1, time) < 249 || endIndex(series.m15, time) < 249 || endIndex(series.h4, time) < 49) continue;
      const ticker = tickerAt(symbol, windowAt(series.h1, time));
      if (ticker) available.push({ ticker, symbol });
    }
    const selected = rankCandidates(available.map((item) => item.ticker), { deepScanCount: config.deepScanCount, explorationSlots: 0, seed: `${config.seed}:${time}` });
    const btcWindow = btc ? { h1: windowAt(btc.h1, time), h4: windowAt(btc.h4, time) } : null;
    const btcReady = btcWindow && btcWindow.h1.length >= 20 && btcWindow.h4.length >= 20 ? btcWindow : null;
    const benchmark = btc && btcReady ? { symbol: "BTCUSDT", m15: windowAt(btc.m15, time), ...btcReady } : null;
    const btcRegime = btcRegimeFromDaily(btcDaily, time);
    // Same for every candidate at this time.
    const contexts = btcReady
      ? { LONG: computeMarketContext(btcReady, "LONG"), SHORT: dataset.marketType === "SPOT" ? undefined : computeMarketContext(btcReady, "SHORT") }
      : {};
    for (const candidate of selected) {
      const series = dataset.series.get(candidate.symbol)!;
      const slices = { m15: windowAt(series.m15, time), h1: windowAt(series.h1, time), h4: windowAt(series.h4, time) };
      const latest = slices.h1.at(-1)!.close;
      const meta = {
        priceChangePercent: candidate.priceChangePercent,
        quoteVolume: candidate.quoteVolume,
        candidateReasons: candidate.candidateReasons,
        priceValidation: {
          price: latest,
          priceSource: "completed_candle" as const,
          binancePrice: null,
          gatePrice: null,
          priceDiscrepancyPct: null,
          priceValidated: false,
          priceValidationStatus: "BINANCE_ONLY" as const,
        },
      };
      let result: ScanResult | null;
      if (dataset.marketType === "SPOT") {
        result = scanSymbol(candidate.symbol, slices, meta, { side: "LONG", marketType: "SPOT", marketContext: contexts.LONG, benchmark, now: time, ablate, rules: config.rules, btcRegime });
      } else {
        const lastFunding = fundingAt(series.funding, time);
        const hours = interval(series.funding.filter((event) => event.time <= time));
        result = scanPerpetual(candidate.symbol, slices, meta, {
          contexts,
          funding: lastFunding ? toFundingSignal(candidate.symbol, lastFunding.rate, hours ?? 8) : undefined,
          fundingRate: lastFunding?.rate ?? null,
          fundingIntervalHours: hours,
          instrument: series.instrument,
          benchmark,
          now: time,
          ablate,
          rules: config.rules,
          btcRegime,
        });
      }
      if (!result || result.tier === "NONE" || result.direction === "NEUTRAL") continue;
      decisions.push({ time, symbol: candidate.symbol, result, h1End: endIndex(series.h1, time) });
    }
  }
  return decisions;
}

export function simulateDecisions(dataset: Dataset, decisions: Decision[], simulation: SimulationConfig, fillDelayBars = 0): SimulatedTrade[] {
  return decisions.map(({ time, symbol, result, h1End }) => {
    const series = dataset.series.get(symbol)!;
    const plan: SignalPlan = {
      symbol,
      signalIndex: h1End + fillDelayBars,
      signalTime: time,
      entryType: result.entryType,
      entry: result.entry,
      stopLoss: result.stopLoss,
      target: result.takeProfit1,
      setupType: result.setup.type,
      regime: result.regime.regime,
      tier: result.tier,
      qualityScore: result.setup.qualityScore,
      marketContext: result.marketContext,
      direction: result.direction === "SHORT" ? "SHORT" : "LONG",
      marketType: dataset.marketType,
    };
    return simulateTrade(plan, series.h1, simulation, series.funding);
  });
}

/** Trend-following baseline: 4h EMA20 vs EMA50 direction, ATR(1h) stop 2x and target 3x, same simulator and portfolio. */
export function emaBaselineTrades(dataset: Dataset, config: RunnerConfig, simulation: SimulationConfig): SimulatedTrade[] {
  const trades: SimulatedTrade[] = [];
  const stepMs = config.stepHours * 3_600_000;
  const firstSignalTime = dataset.start + config.warmupDays * 86_400_000;
  for (let time = firstSignalTime; time <= dataset.end; time += stepMs) {
    for (const [symbol, series] of dataset.series) {
      const h4 = windowAt(series.h4, time, 120);
      const h1 = windowAt(series.h1, time, 60);
      if (h4.length < 60 || h1.length < 30) continue;
      const closes = h4.map((candle) => candle.close);
      const ema20 = emaSeries(closes, 20).at(-1);
      const ema50 = emaSeries(closes, 50).at(-1);
      const atr = atrSeries(h1).at(-1);
      if (ema20 === undefined || ema50 === undefined || !atr) continue;
      const long = ema20 > ema50;
      if (!long && dataset.marketType === "SPOT") continue;
      const entry = h1.at(-1)!.close;
      const side = long ? 1 : -1;
      trades.push(simulateTrade({
        symbol, signalIndex: endIndex(series.h1, time), signalTime: time, entryType: "MARKET", entry,
        stopLoss: entry - side * 2 * atr, target: entry + side * 3 * atr, setupType: "TREND_PULLBACK", regime: "baseline",
        tier: "B", qualityScore: 0, marketContext: { riskMode: "NEUTRAL", btcTrend1h: "range", btcTrend4h: "range", btcVolatility: "normal", reason: "baseline" },
        direction: long ? "LONG" : "SHORT", marketType: dataset.marketType,
      }, series.h1, simulation, series.funding));
    }
  }
  return trades;
}

export function evaluate(trades: SimulatedTrade[], config: RunnerConfig, period: { start: number; end: number }): BacktestMetrics {
  return computeMetrics(trades, simulatePortfolio(trades, config.portfolio), period);
}

export function variant(name: string, trades: SimulatedTrade[], config: RunnerConfig, firstSignalTime: number, end: number): VariantReport {
  const span = end - firstSignalTime;
  const trainEnd = firstSignalTime + span * config.splits.train;
  const validationEnd = firstSignalTime + span * config.splits.validation;
  const ranges: Record<string, [number, number]> = { TRAIN: [firstSignalTime, trainEnd], VALIDATION: [trainEnd, validationEnd], TEST_HOLDOUT: [validationEnd, end] };
  let purged = 0;
  const bySplit: Record<string, BacktestMetrics> = {};
  for (const [split, [from, to]] of Object.entries(ranges)) {
    const inSplit = trades.filter((trade) => trade.signalTime >= from && trade.signalTime < (split === "TEST_HOLDOUT" ? to + 1 : to));
    // Purge trades whose outcome resolves after the split ends so no split's result leaks into the next.
    const kept = inSplit.filter((trade) => trade.exitTime === null || trade.exitTime <= to || split === "TEST_HOLDOUT");
    purged += inSplit.length - kept.length;
    bySplit[split] = evaluate(kept, config, { start: from, end: to });
  }
  const folds: VariantReport["folds"] = [];
  const foldSpan = span / config.folds;
  for (let fold = 0; fold < config.folds; fold++) {
    const from = firstSignalTime + fold * foldSpan;
    const to = from + foldSpan;
    folds.push({ start: new Date(from).toISOString(), end: new Date(to).toISOString(), metrics: evaluate(trades.filter((trade) => trade.signalTime >= from && trade.signalTime < to), config, { start: from, end: to }) });
  }
  return { name, metrics: evaluate(trades, config, { start: firstSignalTime, end }), bySplit, folds, purgedAtSplitBoundaries: purged };
}

function buyAndHold(dataset: Dataset, symbols: string[], from: number, to: number): { returnPct: number; note: string } {
  const returns = symbols.map((symbol) => {
    const h1 = dataset.series.get(symbol)!.h1;
    const a = h1[endIndex(h1, from)];
    const b = h1[endIndex(h1, to)];
    return a && b ? b.close / a.close - 1 : null;
  }).filter((value): value is number => value !== null);
  return { returnPct: returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length * 100 : 0, note: `equal-weight, ${returns.length} symbols, no costs, fully invested` };
}

export function runBacktest(dataset: Dataset, config: RunnerConfig): RunnerReport {
  const simulation = config.simulation ?? (dataset.marketType === "SPOT" ? DEFAULT_SIMULATION_CONFIG : DEFAULT_FUTURES_SIMULATION_CONFIG);
  const firstSignalTime = dataset.start + config.warmupDays * 86_400_000;
  const end = dataset.end;
  const decisions = generateDecisions(dataset, config);
  const trades = simulateDecisions(dataset, decisions, simulation);
  const production = variant("production", trades, config, firstSignalTime, end);
  const period = { start: firstSignalTime, end };

  const stress = {
    doubleCosts: evaluate(simulateDecisions(dataset, decisions, { ...simulation, entryFeeRate: simulation.entryFeeRate * 2, exitFeeRate: simulation.exitFeeRate * 2, slippageRate: simulation.slippageRate * 2 }), config, period),
    delayedFillTwoBars: evaluate(simulateDecisions(dataset, decisions, simulation, 2), config, period),
    ambiguousCollisions: evaluate(simulateDecisions(dataset, decisions, { ...simulation, collisionRule: "AMBIGUOUS" }), config, period),
  };

  const ablations: Record<string, BacktestMetrics> = {};
  for (const family of config.ablations) {
    ablations[`without_${family}`] = evaluate(simulateDecisions(dataset, generateDecisions(dataset, config, [family]), simulation), config, period);
  }

  const symbols = [...dataset.series.keys()];
  const testStart = firstSignalTime + (end - firstSignalTime) * config.splits.validation;
  const baselines: RunnerReport["baselines"] = {
    emaTrend: evaluate(emaBaselineTrades(dataset, config, simulation), config, period),
    buyAndHoldEqualWeight: buyAndHold(dataset, symbols, firstSignalTime, end),
    buyAndHoldEqualWeightTestHoldout: buyAndHold(dataset, symbols, testStart, end),
    btcBuyAndHold: dataset.series.has("BTCUSDT") ? buyAndHold(dataset, ["BTCUSDT"], firstSignalTime, end) : { returnPct: 0, note: "BTCUSDT not in dataset" },
    noSignalCash: { returnPct: 0, note: "idle cash earns 0" },
  };

  const bucket = (score: number) => `${Math.floor(score / 10) * 10}-${Math.floor(score / 10) * 10 + 9}`;
  return {
    period: { start: dataset.start, end, firstSignalTime },
    marketType: dataset.marketType,
    exchange: dataset.exchange,
    symbols,
    simulation,
    production: {
      ...production,
      breakdowns: {
        direction: breakdown(trades, (trade) => trade.direction),
        marketType: breakdown(trades, (trade) => trade.marketType),
        setup: breakdown(trades, (trade) => trade.setupType),
        regime: breakdown(trades, (trade) => trade.regime),
        symbol: breakdown(trades, (trade) => trade.symbol),
        month: breakdown(trades, (trade) => new Date(trade.signalTime).toISOString().slice(0, 7)),
        tier: breakdown(trades, (trade) => trade.tier),
        qualityScoreBucket: breakdown(trades, (trade) => bucket(trade.qualityScore)),
        btcContext: breakdown(trades, (trade) => trade.marketContext.riskMode),
      },
    },
    stress,
    ablations,
    baselines,
    trades,
    notes: [
      "Universe is the configured present-day symbol list gated by first available candle: survivorship bias is NOT removed.",
      "No parameters are fitted by this runner; TRAIN/VALIDATION/TEST_HOLDOUT are reported for stability only and the holdout was not used for any selection.",
      "Equity is marked only at trade exits; intratrade drawdown is not captured.",
      "Leverage and liquidation are not modeled: perpetual positions use unleveraged notional (notional <= free equity).",
      "Stop/target collisions in one bar default to STOP_FIRST; see stress.ambiguousCollisions.",
      dataset.marketType === "USDT_PERPETUAL" ? "Funding applied at historical settlement times from the provider; BTC context uses the BTC perpetual from the same dataset." : "Spot: long-only.",
    ],
  };
}
