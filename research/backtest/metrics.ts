import type { PortfolioResult, SimulatedTrade } from "./simulator";

export interface ConfidenceInterval {
  low: number;
  high: number;
  level: number;
  resamples: number;
}

export interface BacktestMetrics {
  signals: number;
  filled: number;
  fillRate: number;
  averageFillLatencyBars: number;
  winRate: number;
  lossRate: number;
  timeoutRate: number;
  unfilledRate: number;
  invalidatedBeforeFill: number;
  ambiguous: number;
  stopTargetCollisions: number;
  gapThroughStops: number;
  expectancyGrossPct: number;
  expectancyNetPct: number;
  expectancyNetR: number;
  /** Seeded bootstrap interval for net expectancy per trade (percent). Null when fewer than 10 fills. */
  expectancyNetPctCI: ConfidenceInterval | null;
  profitFactor: number | null;
  /** Mean / standard deviation of per-trade net returns. Not annualized. */
  perTradeSharpe: number;
  /** perTradeSharpe * sqrt(n): a t-statistic for mean net return != 0 (assumes independent trades). */
  tStatistic: number;
  /** Daily-equity Sharpe, sqrt(365) annualization, idle cash earns 0, equity is marked only at trade exits. */
  dailySharpeAnnualized: number | null;
  dailySortinoAnnualized: number | null;
  maximumDrawdownPct: number;
  recoveryFactor: number | null;
  totalReturnPct: number;
  averageHoldingHours: number;
  medianHoldingHours: number;
  exposurePct: number;
  turnover: number;
  tradeFrequencyPer30Days: number;
  longestLosingStreak: number;
  /** Mean of the worst 5% of net trade returns (percent). */
  tailLossPct5: number | null;
  feesContributionPct: number;
  slippageContributionPct: number;
  fundingContributionPct: number;
  finalEquity: number;
  sampleSizeWarning: string | null;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function deviation(values: number[], center: number): number {
  return values.length > 1 ? Math.sqrt(values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1)) : 0;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Deterministic PRNG (mulberry32) so bootstrap intervals are reproducible. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function bootstrapMeanCI(values: number[], resamples = 2000, level = 0.95, seed = 42): ConfidenceInterval | null {
  if (values.length < 10) return null;
  const random = seededRandom(seed);
  const means: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[Math.floor(random() * values.length)];
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  const alpha = (1 - level) / 2;
  return { low: means[Math.floor(alpha * resamples)], high: means[Math.min(resamples - 1, Math.ceil((1 - alpha) * resamples) - 1)], level, resamples };
}

/** Daily equity returns from an exit-marked equity curve; days without exits carry equity forward. */
export function dailyReturns(curve: Array<{ time: number; equity: number }>, start: number, end: number): number[] {
  if (curve.length === 0 || end <= start) return [];
  const day = 86_400_000;
  const points = [...curve].sort((a, b) => a.time - b.time);
  const returns: number[] = [];
  let pointer = 0;
  let equity = points[0].equity;
  let previous = equity;
  for (let t = Math.floor(start / day) * day + day; t <= end + day; t += day) {
    while (pointer < points.length && points[pointer].time < t) { equity = points[pointer].equity; pointer++; }
    returns.push(previous > 0 ? equity / previous - 1 : 0);
    previous = equity;
  }
  return returns;
}

export function computeMetrics(
  trades: SimulatedTrade[],
  portfolio: PortfolioResult,
  period?: { start: number; end: number }
): BacktestMetrics {
  const filled = trades.filter((trade) => trade.fillTime !== null && trade.outcome !== "AMBIGUOUS");
  const wins = filled.filter((trade) => trade.outcome === "FILLED_WIN");
  const losses = filled.filter((trade) => trade.outcome === "FILLED_LOSS");
  const timeouts = filled.filter((trade) => trade.outcome === "FILLED_TIMEOUT");
  const returns = filled.map((trade) => trade.netReturnPct / 100);
  const gross = filled.map((trade) => trade.grossReturnPct);
  const net = filled.map((trade) => trade.netReturnPct);
  const average = mean(returns);
  const standardDeviation = deviation(returns, average);
  const grossProfit = net.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const grossLoss = Math.abs(net.filter((value) => value < 0).reduce((sum, value) => sum + value, 0));
  const holds = filled.map((trade) => trade.barsHeld);
  let longestLosingStreak = 0;
  let currentStreak = 0;
  for (const trade of [...filled].sort((a, b) => (a.exitTime ?? 0) - (b.exitTime ?? 0))) {
    currentStreak = trade.netReturnPct < 0 ? currentStreak + 1 : 0;
    longestLosingStreak = Math.max(longestLosingStreak, currentStreak);
  }
  const first = period?.start ?? Math.min(...trades.map((trade) => trade.signalTime), Number.POSITIVE_INFINITY);
  const last = period?.end ?? Math.max(...trades.map((trade) => trade.exitTime ?? trade.signalTime), 0);
  const periodHours = Number.isFinite(first) && last > first ? (last - first) / 3_600_000 : 0;
  const totalHoldingHours = filled.reduce((sum, trade) => sum + trade.barsHeld, 0);
  const totalReturnPct = (portfolio.finalEquity / portfolio.initialEquity - 1) * 100;
  const daily = Number.isFinite(first) && last > first ? dailyReturns(portfolio.equityCurve, first, last) : [];
  const dailyMean = mean(daily);
  const dailyDeviation = deviation(daily, dailyMean);
  const dailyDownside = Math.sqrt(mean(daily.map((value) => Math.min(0, value) ** 2)));
  const sortedNet = [...net].sort((a, b) => a - b);
  const tailCount = Math.max(1, Math.floor(sortedNet.length * 0.05));
  const latencies = filled.map((trade) => trade.fillLatencyBars).filter((value): value is number => value !== null);

  return {
    signals: trades.length,
    filled: filled.length,
    fillRate: trades.length ? filled.length / trades.length : 0,
    averageFillLatencyBars: mean(latencies),
    winRate: filled.length ? wins.length / filled.length : 0,
    lossRate: filled.length ? losses.length / filled.length : 0,
    timeoutRate: filled.length ? timeouts.length / filled.length : 0,
    unfilledRate: trades.length ? trades.filter((trade) => trade.outcome === "UNFILLED" || trade.outcome === "INVALIDATED_BEFORE_FILL").length / trades.length : 0,
    invalidatedBeforeFill: trades.filter((trade) => trade.outcome === "INVALIDATED_BEFORE_FILL").length,
    ambiguous: trades.filter((trade) => trade.outcome === "AMBIGUOUS").length,
    stopTargetCollisions: trades.filter((trade) => trade.collision).length,
    gapThroughStops: trades.filter((trade) => trade.gapThrough).length,
    expectancyGrossPct: mean(gross),
    expectancyNetPct: mean(net),
    expectancyNetR: mean(filled.map((trade) => trade.rMultiple)),
    expectancyNetPctCI: bootstrapMeanCI(net),
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
    perTradeSharpe: standardDeviation > 0 ? average / standardDeviation : 0,
    tStatistic: standardDeviation > 0 ? average / standardDeviation * Math.sqrt(filled.length) : 0,
    dailySharpeAnnualized: daily.length > 1 && dailyDeviation > 0 ? dailyMean / dailyDeviation * Math.sqrt(365) : null,
    dailySortinoAnnualized: daily.length > 1 && dailyDownside > 0 ? dailyMean / dailyDownside * Math.sqrt(365) : null,
    maximumDrawdownPct: portfolio.maxDrawdownPct,
    recoveryFactor: portfolio.maxDrawdownPct > 0 ? totalReturnPct / portfolio.maxDrawdownPct : totalReturnPct > 0 ? null : 0,
    totalReturnPct,
    averageHoldingHours: mean(holds),
    medianHoldingHours: median(holds),
    exposurePct: periodHours > 0 ? Math.min(100, totalHoldingHours / periodHours * 100) : 0,
    turnover: portfolio.turnover,
    tradeFrequencyPer30Days: periodHours > 0 ? filled.length / periodHours * 24 * 30 : 0,
    longestLosingStreak,
    tailLossPct5: sortedNet.length ? mean(sortedNet.slice(0, tailCount)) : null,
    feesContributionPct: -filled.reduce((sum, trade) => sum + trade.feesPct, 0),
    slippageContributionPct: -filled.reduce((sum, trade) => sum + trade.slippagePct, 0),
    fundingContributionPct: filled.reduce((sum, trade) => sum + trade.fundingPct, 0),
    finalEquity: portfolio.finalEquity,
    sampleSizeWarning: filled.length < 30 ? `Only ${filled.length} filled trades; results are not statistically meaningful.` : null,
  };
}

export interface BreakdownRow {
  signals: number;
  filled: number;
  winRate: number;
  expectancyNetPct: number;
  expectancyNetR: number;
}

export function breakdown<T extends string>(trades: SimulatedTrade[], key: (trade: SimulatedTrade) => T): Record<T, BreakdownRow> {
  const grouped = new Map<T, SimulatedTrade[]>();
  for (const trade of trades) grouped.set(key(trade), [...(grouped.get(key(trade)) ?? []), trade]);
  return Object.fromEntries([...grouped].map(([name, group]) => {
    const filled = group.filter((trade) => trade.fillTime !== null && trade.outcome !== "AMBIGUOUS");
    return [name, {
      signals: group.length,
      filled: filled.length,
      winRate: filled.length ? filled.filter((trade) => trade.outcome === "FILLED_WIN").length / filled.length : 0,
      expectancyNetPct: mean(filled.map((trade) => trade.netReturnPct)),
      expectancyNetR: mean(filled.map((trade) => trade.rMultiple)),
    }];
  })) as Record<T, BreakdownRow>;
}
