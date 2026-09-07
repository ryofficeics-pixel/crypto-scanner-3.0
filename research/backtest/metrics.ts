import type { PortfolioResult, SimulatedTrade } from "./simulator";

export interface BacktestMetrics {
  signals: number;
  filled: number;
  fillRate: number;
  winRate: number;
  lossRate: number;
  timeoutRate: number;
  unfilledRate: number;
  ambiguous: number;
  expectancyGrossPct: number;
  expectancyNetPct: number;
  profitFactor: number | null;
  sharpe: number;
  sortino: number;
  maximumDrawdownPct: number;
  recoveryFactor: number | null;
  averageHoldingHours: number;
  medianHoldingHours: number;
  exposurePct: number;
  tradeFrequencyPer30Days: number;
  longestLosingStreak: number;
  finalEquity: number;
}

function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function deviation(values: number[], center: number): number {
  return values.length > 1 ? Math.sqrt(values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1)) : 0;
}

export function computeMetrics(trades: SimulatedTrade[], portfolio: PortfolioResult): BacktestMetrics {
  const filled = trades.filter((trade) => trade.fillTime !== null && trade.outcome !== "AMBIGUOUS");
  const wins = filled.filter((trade) => trade.outcome === "FILLED_WIN");
  const losses = filled.filter((trade) => trade.outcome === "FILLED_LOSS");
  const timeouts = filled.filter((trade) => trade.outcome === "FILLED_TIMEOUT");
  const returns = filled.map((trade) => trade.netReturnPct / 100);
  const gross = filled.map((trade) => trade.grossReturnPct);
  const net = filled.map((trade) => trade.netReturnPct);
  const average = mean(returns);
  const standardDeviation = deviation(returns, average);
  const downside = returns.filter((value) => value < 0);
  const downsideDeviation = Math.sqrt(mean(downside.map((value) => value ** 2)));
  const grossProfit = net.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const grossLoss = Math.abs(net.filter((value) => value < 0).reduce((sum, value) => sum + value, 0));
  const holds = filled.map((trade) => trade.barsHeld).sort((a, b) => a - b);
  let longestLosingStreak = 0;
  let currentStreak = 0;
  for (const trade of [...filled].sort((a, b) => a.signalTime - b.signalTime)) {
    currentStreak = trade.netReturnPct < 0 ? currentStreak + 1 : 0;
    longestLosingStreak = Math.max(longestLosingStreak, currentStreak);
  }
  const first = Math.min(...trades.map((trade) => trade.signalTime), Number.POSITIVE_INFINITY);
  const last = Math.max(...trades.map((trade) => trade.exitTime ?? trade.signalTime), 0);
  const periodHours = Number.isFinite(first) && last > first ? (last - first) / 3_600_000 : 0;
  const totalHoldingHours = filled.reduce((sum, trade) => sum + trade.barsHeld, 0);
  const returnPct = (portfolio.finalEquity / portfolio.initialEquity - 1) * 100;

  return {
    signals: trades.length,
    filled: filled.length,
    fillRate: trades.length ? filled.length / trades.length : 0,
    winRate: filled.length ? wins.length / filled.length : 0,
    lossRate: filled.length ? losses.length / filled.length : 0,
    timeoutRate: filled.length ? timeouts.length / filled.length : 0,
    unfilledRate: trades.length ? trades.filter((trade) => trade.outcome === "UNFILLED" || trade.outcome === "INVALIDATED_BEFORE_FILL").length / trades.length : 0,
    ambiguous: trades.filter((trade) => trade.outcome === "AMBIGUOUS").length,
    expectancyGrossPct: mean(gross),
    expectancyNetPct: mean(net),
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
    sharpe: standardDeviation > 0 ? average / standardDeviation * Math.sqrt(Math.max(1, filled.length)) : 0,
    sortino: downsideDeviation > 0 ? average / downsideDeviation * Math.sqrt(Math.max(1, filled.length)) : 0,
    maximumDrawdownPct: portfolio.maxDrawdownPct,
    recoveryFactor: portfolio.maxDrawdownPct > 0 ? returnPct / portfolio.maxDrawdownPct : returnPct > 0 ? null : 0,
    averageHoldingHours: mean(holds),
    medianHoldingHours: holds.length ? holds[Math.floor(holds.length / 2)] : 0,
    exposurePct: periodHours > 0 ? Math.min(100, totalHoldingHours / periodHours * 100) : 0,
    tradeFrequencyPer30Days: periodHours > 0 ? filled.length / periodHours * 24 * 30 : 0,
    longestLosingStreak,
    finalEquity: portfolio.finalEquity,
  };
}

export function breakdown<T extends string>(trades: SimulatedTrade[], key: (trade: SimulatedTrade) => T): Record<T, { signals: number; filled: number; expectancyNetPct: number }> {
  const grouped = new Map<T, SimulatedTrade[]>();
  for (const trade of trades) grouped.set(key(trade), [...(grouped.get(key(trade)) ?? []), trade]);
  return Object.fromEntries([...grouped].map(([name, group]) => {
    const filled = group.filter((trade) => trade.fillTime !== null && trade.outcome !== "AMBIGUOUS");
    return [name, { signals: group.length, filled: filled.length, expectancyNetPct: mean(filled.map((trade) => trade.netReturnPct)) }];
  })) as Record<T, { signals: number; filled: number; expectancyNetPct: number }>;
}
