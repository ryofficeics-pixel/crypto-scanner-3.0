import type { Candle } from "@/lib/binance";
import type { EntryType, MarketContext, SetupType, Tier } from "@/lib/scoring";

export type CollisionRule = "STOP_FIRST" | "AMBIGUOUS";
export type TradeOutcome = "FILLED_WIN" | "FILLED_LOSS" | "FILLED_TIMEOUT" | "UNFILLED" | "INVALIDATED_BEFORE_FILL" | "AMBIGUOUS";

export interface SimulationConfig {
  entryFeeRate: number;
  exitFeeRate: number;
  slippageRate: number;
  entryExpiryBars: number;
  maxHoldingBars: number;
  collisionRule: CollisionRule;
}

export interface SignalPlan {
  symbol: string;
  signalIndex: number;
  signalTime: number;
  entryType: EntryType;
  entry: number;
  stopLoss: number;
  target: number;
  setupType: SetupType;
  regime: string;
  tier: Tier;
  qualityScore: number;
  marketContext: MarketContext;
}

export interface SimulatedTrade extends SignalPlan {
  outcome: TradeOutcome;
  fillIndex: number | null;
  exitIndex: number | null;
  fillTime: number | null;
  exitTime: number | null;
  grossReturnPct: number;
  netReturnPct: number;
  barsHeld: number;
}

export const DEFAULT_SIMULATION_CONFIG: SimulationConfig = {
  entryFeeRate: 0.001,
  exitFeeRate: 0.001,
  slippageRate: 0.0005,
  entryExpiryBars: 24,
  maxHoldingBars: 14 * 24,
  collisionRule: "STOP_FIRST",
};

export function completedCandlesAt(candles: Candle[], time: number): Candle[] {
  return candles.filter((candle) => candle.closeTime <= time);
}

function unfilled(plan: SignalPlan, outcome: "UNFILLED" | "INVALIDATED_BEFORE_FILL"): SimulatedTrade {
  return { ...plan, outcome, fillIndex: null, exitIndex: null, fillTime: null, exitTime: null, grossReturnPct: 0, netReturnPct: 0, barsHeld: 0 };
}

export function simulateLongTrade(
  plan: SignalPlan,
  candles: Candle[],
  config: SimulationConfig = DEFAULT_SIMULATION_CONFIG
): SimulatedTrade {
  if (plan.entryType === "WAIT_FOR_CONFIRMATION") return unfilled(plan, "UNFILLED");
  const firstFuture = plan.signalIndex + 1;
  const lastEntryIndex = Math.min(candles.length - 1, plan.signalIndex + config.entryExpiryBars);
  let fillIndex: number | null = plan.entryType === "MARKET" && firstFuture < candles.length ? firstFuture : null;

  if (plan.entryType === "LIMIT") {
    for (let index = firstFuture; index <= lastEntryIndex; index++) {
      const candle = candles[index];
      if (candle.open < plan.stopLoss && candle.high < plan.entry) return unfilled(plan, "INVALIDATED_BEFORE_FILL");
      if (candle.low <= plan.entry && candle.high >= plan.entry) { fillIndex = index; break; }
    }
  }
  if (fillIndex === null) return unfilled(plan, "UNFILLED");

  const nominalEntry = plan.entryType === "MARKET" ? candles[fillIndex].open : plan.entry;
  const netEntry = nominalEntry * (1 + config.slippageRate);
  const lastExitIndex = Math.min(candles.length - 1, fillIndex + config.maxHoldingBars);
  for (let index = fillIndex; index <= lastExitIndex; index++) {
    const candle = candles[index];
    const stopHit = candle.low <= plan.stopLoss;
    const targetHit = candle.high >= plan.target;
    if (!stopHit && !targetHit) continue;
    if (stopHit && targetHit && config.collisionRule === "AMBIGUOUS") {
      return { ...plan, outcome: "AMBIGUOUS", fillIndex, exitIndex: index, fillTime: candles[fillIndex].openTime, exitTime: candle.closeTime, grossReturnPct: 0, netReturnPct: 0, barsHeld: index - fillIndex };
    }
    const won = targetHit && !stopHit;
    const nominalExit = won ? plan.target : plan.stopLoss;
    const netExit = nominalExit * (1 - config.slippageRate);
    const grossReturnPct = (nominalExit - nominalEntry) / nominalEntry * 100;
    const netReturnPct = ((netExit * (1 - config.exitFeeRate)) / (netEntry * (1 + config.entryFeeRate)) - 1) * 100;
    return {
      ...plan,
      outcome: won ? "FILLED_WIN" : "FILLED_LOSS",
      fillIndex,
      exitIndex: index,
      fillTime: candles[fillIndex].openTime,
      exitTime: candle.closeTime,
      grossReturnPct,
      netReturnPct,
      barsHeld: index - fillIndex,
    };
  }

  const exitIndex = lastExitIndex;
  const nominalExit = candles[exitIndex].close;
  const netExit = nominalExit * (1 - config.slippageRate);
  return {
    ...plan,
    outcome: "FILLED_TIMEOUT",
    fillIndex,
    exitIndex,
    fillTime: candles[fillIndex].openTime,
    exitTime: candles[exitIndex].closeTime,
    grossReturnPct: (nominalExit - nominalEntry) / nominalEntry * 100,
    netReturnPct: ((netExit * (1 - config.exitFeeRate)) / (netEntry * (1 + config.entryFeeRate)) - 1) * 100,
    barsHeld: exitIndex - fillIndex,
  };
}

export interface PortfolioConfig {
  initialEquity: number;
  riskPerTrade: number;
  maxConcurrentPositions: number;
}

export interface PortfolioResult {
  initialEquity: number;
  finalEquity: number;
  maxDrawdownPct: number;
  equityCurve: Array<{ time: number; equity: number }>;
  acceptedTrades: SimulatedTrade[];
  skippedForCapacity: number;
}

export function simulatePortfolio(trades: SimulatedTrade[], config: PortfolioConfig): PortfolioResult {
  const filled = trades
    .filter((trade) => trade.fillTime !== null && trade.exitTime !== null && trade.outcome !== "AMBIGUOUS")
    .sort((a, b) => a.fillTime! - b.fillTime! || a.symbol.localeCompare(b.symbol));
  const active: Array<{ trade: SimulatedTrade; allocation: number }> = [];
  const acceptedTrades: SimulatedTrade[] = [];
  const equityCurve = [{ time: filled[0]?.fillTime ?? 0, equity: config.initialEquity }];
  let equity = config.initialEquity;
  let peak = equity;
  let maxDrawdownPct = 0;
  let skippedForCapacity = 0;

  const settle = (position: { trade: SimulatedTrade; allocation: number }) => {
    equity += position.allocation * position.trade.netReturnPct / 100;
    equityCurve.push({ time: position.trade.exitTime!, equity });
    peak = Math.max(peak, equity);
    maxDrawdownPct = Math.max(maxDrawdownPct, (peak - equity) / peak * 100);
  };

  for (const trade of filled) {
    active.sort((a, b) => a.trade.exitTime! - b.trade.exitTime!);
    while (active.length && active[0].trade.exitTime! <= trade.fillTime!) settle(active.shift()!);
    if (active.length >= config.maxConcurrentPositions) { skippedForCapacity++; continue; }
    const riskPct = Math.max(0.0001, (trade.entry - trade.stopLoss) / trade.entry);
    const riskBudget = equity * config.riskPerTrade;
    const committed = active.reduce((sum, position) => sum + position.allocation, 0);
    const allocation = Math.min(Math.max(0, equity - committed), riskBudget / riskPct);
    if (allocation <= 0) { skippedForCapacity++; continue; }
    active.push({ trade, allocation });
    acceptedTrades.push(trade);
  }

  active.sort((a, b) => a.trade.exitTime! - b.trade.exitTime!);
  for (const position of active) settle(position);

  return { initialEquity: config.initialEquity, finalEquity: equity, maxDrawdownPct, equityCurve, acceptedTrades, skippedForCapacity };
}
