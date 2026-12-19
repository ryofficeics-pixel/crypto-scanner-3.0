import type { Candle } from "@/lib/market/types";
import type { EntryType, MarketContext, SetupType, Tier } from "@/lib/scoring";

export type CollisionRule = "STOP_FIRST" | "AMBIGUOUS";
export type TradeOutcome = "FILLED_WIN" | "FILLED_LOSS" | "FILLED_TIMEOUT" | "UNFILLED" | "INVALIDATED_BEFORE_FILL" | "AMBIGUOUS";
export type TradeDirection = "LONG" | "SHORT";
export type SimMarketType = "SPOT" | "USDT_PERPETUAL";

export interface SimulationConfig {
  entryFeeRate: number;
  exitFeeRate: number;
  slippageRate: number;
  entryExpiryBars: number;
  maxHoldingBars: number;
  collisionRule: CollisionRule;
}

export interface FundingEvent {
  /** Funding settlement time, UTC epoch ms. */
  time: number;
  /** Funding rate as a fraction (0.0001 = 0.01%). Positive: longs pay shorts. */
  rate: number;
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
  /** Defaults to LONG. Spot plans must be LONG. */
  direction?: TradeDirection;
  /** Defaults to SPOT. */
  marketType?: SimMarketType;
}

export interface SimulatedTrade extends SignalPlan {
  direction: TradeDirection;
  marketType: SimMarketType;
  outcome: TradeOutcome;
  fillIndex: number | null;
  exitIndex: number | null;
  fillTime: number | null;
  exitTime: number | null;
  fillPrice: number | null;
  exitPrice: number | null;
  grossReturnPct: number;
  netReturnPct: number;
  feesPct: number;
  slippagePct: number;
  fundingPct: number;
  /** Net return divided by the planned entry-to-stop distance. */
  rMultiple: number;
  /** Exit happened at a bar open beyond the stop (gap-through). */
  gapThrough: boolean;
  /** One bar touched both stop and target; resolved by collisionRule. */
  collision: boolean;
  barsHeld: number;
  fillLatencyBars: number | null;
}

export const DEFAULT_SIMULATION_CONFIG: SimulationConfig = {
  entryFeeRate: 0.001,
  exitFeeRate: 0.001,
  slippageRate: 0.0005,
  entryExpiryBars: 24,
  maxHoldingBars: 14 * 24,
  collisionRule: "STOP_FIRST",
};

/** Binance USD-M taker fee (VIP0, no BNB discount) as a conservative perpetual default. */
export const DEFAULT_FUTURES_SIMULATION_CONFIG: SimulationConfig = {
  ...DEFAULT_SIMULATION_CONFIG,
  entryFeeRate: 0.0005,
  exitFeeRate: 0.0005,
};

export function completedCandlesAt(candles: Candle[], time: number): Candle[] {
  return candles.filter((candle) => candle.closeTime <= time);
}

function base(plan: SignalPlan): Omit<SimulatedTrade, "outcome"> {
  return {
    ...plan,
    direction: plan.direction ?? "LONG",
    marketType: plan.marketType ?? "SPOT",
    fillIndex: null, exitIndex: null, fillTime: null, exitTime: null, fillPrice: null, exitPrice: null,
    grossReturnPct: 0, netReturnPct: 0, feesPct: 0, slippagePct: 0, fundingPct: 0, rMultiple: 0,
    gapThrough: false, collision: false, barsHeld: 0, fillLatencyBars: null,
  };
}

/** Reject plans whose levels are non-finite or on the wrong side of entry. */
export function planIsValid(plan: SignalPlan): boolean {
  const direction = plan.direction ?? "LONG";
  const values = [plan.entry, plan.stopLoss, plan.target];
  if (!values.every((value) => Number.isFinite(value) && value > 0)) return false;
  if ((plan.marketType ?? "SPOT") === "SPOT" && direction === "SHORT") return false;
  return direction === "LONG"
    ? plan.stopLoss < plan.entry && plan.target > plan.entry
    : plan.stopLoss > plan.entry && plan.target < plan.entry;
}

/**
 * Direction-aware single-trade simulation on completed candles after the signal.
 *
 * - MARKET fills at the next bar open; LIMIT fills when a later bar trades through entry.
 * - A bar that opens beyond the stop exits at that open (gap-through), never at the stop.
 * - A bar that touches both stop and target is resolved by collisionRule (default STOP_FIRST).
 * - Slippage is adverse on both sides; fees are charged on entry and exit notional.
 * - Perpetual funding is applied for every settlement strictly after fill and at or before exit.
 */
export function simulateTrade(
  plan: SignalPlan,
  candles: Candle[],
  config: SimulationConfig = DEFAULT_SIMULATION_CONFIG,
  funding: FundingEvent[] = []
): SimulatedTrade {
  const template = base(plan);
  const side = template.direction === "LONG" ? 1 : -1;
  if (!planIsValid(plan)) return { ...template, outcome: "UNFILLED" };
  if (plan.entryType === "WAIT_FOR_CONFIRMATION") return { ...template, outcome: "UNFILLED" };

  const firstFuture = plan.signalIndex + 1;
  const lastEntryIndex = Math.min(candles.length - 1, plan.signalIndex + config.entryExpiryBars);
  let fillIndex: number | null = plan.entryType === "MARKET" && firstFuture < candles.length ? firstFuture : null;

  if (plan.entryType === "LIMIT") {
    for (let index = firstFuture; index <= lastEntryIndex; index++) {
      const candle = candles[index];
      const openedBeyondStop = side === 1 ? candle.open <= plan.stopLoss : candle.open >= plan.stopLoss;
      if (openedBeyondStop) return { ...template, outcome: "INVALIDATED_BEFORE_FILL" };
      if (candle.low <= plan.entry && candle.high >= plan.entry) { fillIndex = index; break; }
    }
  }
  if (fillIndex === null) return { ...template, outcome: "UNFILLED" };

  const fillPrice = plan.entryType === "MARKET" ? candles[fillIndex].open : plan.entry;
  const lastExitIndex = Math.min(candles.length - 1, fillIndex + config.maxHoldingBars);
  let exitIndex = lastExitIndex;
  let exitPrice = candles[lastExitIndex].close;
  let outcome: TradeOutcome = "FILLED_TIMEOUT";
  let gapThrough = false;
  let collision = false;

  for (let index = fillIndex; index <= lastExitIndex; index++) {
    const candle = candles[index];
    if (index > fillIndex) {
      const gapStop = side === 1 ? candle.open <= plan.stopLoss : candle.open >= plan.stopLoss;
      if (gapStop) {
        exitIndex = index; exitPrice = candle.open; outcome = "FILLED_LOSS"; gapThrough = true;
        break;
      }
    }
    const stopHit = side === 1 ? candle.low <= plan.stopLoss : candle.high >= plan.stopLoss;
    const targetHit = side === 1 ? candle.high >= plan.target : candle.low <= plan.target;
    if (!stopHit && !targetHit) continue;
    collision = stopHit && targetHit;
    if (collision && config.collisionRule === "AMBIGUOUS") {
      return {
        ...template, outcome: "AMBIGUOUS", fillIndex, exitIndex: index, fillTime: candles[fillIndex].openTime,
        exitTime: candle.closeTime, fillPrice, exitPrice: null, collision, barsHeld: index - fillIndex,
        fillLatencyBars: fillIndex - plan.signalIndex,
      };
    }
    exitIndex = index;
    if (stopHit) { exitPrice = plan.stopLoss; outcome = "FILLED_LOSS"; } else { exitPrice = plan.target; outcome = "FILLED_WIN"; }
    break;
  }

  const fillTime = candles[fillIndex].openTime;
  const exitTime = candles[exitIndex].closeTime;
  const entryExec = fillPrice * (1 + side * config.slippageRate);
  const exitExec = exitPrice * (1 - side * config.slippageRate);
  const grossReturn = side * (exitPrice - fillPrice) / fillPrice;
  const afterSlippage = side * (exitExec - entryExec) / entryExec;
  const fees = config.entryFeeRate + config.exitFeeRate * (exitExec / entryExec);
  const fundingReturn = template.marketType === "USDT_PERPETUAL"
    ? -side * funding.filter((event) => event.time > fillTime && event.time <= exitTime).reduce((sum, event) => sum + event.rate, 0)
    : 0;
  const net = afterSlippage - fees + fundingReturn;
  const riskFraction = Math.abs(plan.entry - plan.stopLoss) / plan.entry;

  return {
    ...template,
    outcome,
    fillIndex,
    exitIndex,
    fillTime,
    exitTime,
    fillPrice,
    exitPrice,
    grossReturnPct: grossReturn * 100,
    netReturnPct: net * 100,
    feesPct: fees * 100,
    slippagePct: (grossReturn - afterSlippage) * 100,
    fundingPct: fundingReturn * 100,
    rMultiple: riskFraction > 0 ? net / riskFraction : 0,
    gapThrough,
    collision,
    barsHeld: exitIndex - fillIndex,
    fillLatencyBars: fillIndex - plan.signalIndex,
  };
}

/** Backwards-compatible long-only entry point. */
export function simulateLongTrade(
  plan: SignalPlan,
  candles: Candle[],
  config: SimulationConfig = DEFAULT_SIMULATION_CONFIG
): SimulatedTrade {
  return simulateTrade({ ...plan, direction: "LONG" }, candles, config);
}

export interface PortfolioConfig {
  initialEquity: number;
  /** Fraction of current equity lost if the stop is hit at the planned price. */
  riskPerTrade: number;
  maxConcurrentPositions: number;
  /** Maximum notional per position as a fraction of equity. Leverage is not modeled: notional <= free equity. */
  maxNotionalFraction?: number;
  /** Reject a new position while another one is open on the same symbol and market. Default true. */
  onePositionPerInstrument?: boolean;
  /** Maximum simultaneous positions in one direction. */
  maxSameDirection?: number;
  /** Stop opening positions while drawdown from peak exceeds this percent. */
  haltDrawdownPct?: number;
}

export interface PortfolioResult {
  initialEquity: number;
  finalEquity: number;
  maxDrawdownPct: number;
  equityCurve: Array<{ time: number; equity: number }>;
  acceptedTrades: SimulatedTrade[];
  skippedForCapacity: number;
  skippedForDuplicate: number;
  skippedForDrawdown: number;
  turnover: number;
}

export function simulatePortfolio(trades: SimulatedTrade[], config: PortfolioConfig): PortfolioResult {
  const maxNotionalFraction = config.maxNotionalFraction ?? 1;
  const onePerInstrument = config.onePositionPerInstrument ?? true;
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
  let skippedForDuplicate = 0;
  let skippedForDrawdown = 0;
  let traded = 0;

  const settle = (position: { trade: SimulatedTrade; allocation: number }) => {
    equity += position.allocation * position.trade.netReturnPct / 100;
    equityCurve.push({ time: position.trade.exitTime!, equity });
    peak = Math.max(peak, equity);
    maxDrawdownPct = Math.max(maxDrawdownPct, (peak - equity) / peak * 100);
  };

  for (const trade of filled) {
    active.sort((a, b) => a.trade.exitTime! - b.trade.exitTime!);
    while (active.length && active[0].trade.exitTime! <= trade.fillTime!) settle(active.shift()!);
    if (config.haltDrawdownPct !== undefined && (peak - equity) / peak * 100 > config.haltDrawdownPct) { skippedForDrawdown++; continue; }
    if (onePerInstrument && active.some((position) => position.trade.symbol === trade.symbol && position.trade.marketType === trade.marketType)) { skippedForDuplicate++; continue; }
    if (active.length >= config.maxConcurrentPositions) { skippedForCapacity++; continue; }
    if (config.maxSameDirection !== undefined && active.filter((position) => position.trade.direction === trade.direction).length >= config.maxSameDirection) { skippedForCapacity++; continue; }
    const riskPct = Math.max(0.0001, Math.abs(trade.entry - trade.stopLoss) / trade.entry);
    const riskBudget = equity * config.riskPerTrade;
    const committed = active.reduce((sum, position) => sum + position.allocation, 0);
    const allocation = Math.min(Math.max(0, equity - committed), riskBudget / riskPct, equity * maxNotionalFraction);
    if (allocation <= 0) { skippedForCapacity++; continue; }
    active.push({ trade, allocation });
    acceptedTrades.push(trade);
    traded += allocation * 2;
  }

  active.sort((a, b) => a.trade.exitTime! - b.trade.exitTime!);
  for (const position of active) settle(position);

  return {
    initialEquity: config.initialEquity,
    finalEquity: equity,
    maxDrawdownPct,
    equityCurve,
    acceptedTrades,
    skippedForCapacity,
    skippedForDuplicate,
    skippedForDrawdown,
    turnover: traded / config.initialEquity,
  };
}
