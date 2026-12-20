import type { MarketType } from "../market/types";

export type TradeSide = "LONG" | "SHORT";

/** Explicit transaction-cost assumptions attached to every plan. Research defaults, not account-specific. */
export interface CostModel {
  marketType: MarketType;
  feeRatePerSide: number;
  slippageRatePerSide: number;
  fundingRatePerInterval: number | null;
  fundingIntervalHours: number | null;
  assumedHoldingHours: number;
  /** Signed funding cost for this direction as % of notional over the assumed holding period (positive = cost). */
  estimatedFundingCostPct: number | null;
  /** Fees + slippage on both sides + estimated funding, % of notional. */
  roundTripCostPct: number;
  notes: string[];
}

export const SPOT_TAKER_FEE = 0.001;
export const DEFAULT_SLIPPAGE = 0.0005;
export const DEFAULT_HOLDING_HOURS = 24;

export function buildCostModel(input: {
  marketType: MarketType;
  side: TradeSide;
  takerFeeRate?: number | null;
  spreadPct?: number | null;
  fundingRate?: number | null;
  fundingIntervalHours?: number | null;
  holdingHours?: number;
}): CostModel {
  const notes: string[] = [];
  const holding = input.holdingHours ?? DEFAULT_HOLDING_HOURS;
  const fee = input.marketType === "SPOT" ? input.takerFeeRate ?? SPOT_TAKER_FEE : input.takerFeeRate ?? 0.0005;
  if (input.marketType === "SPOT") notes.push(input.takerFeeRate ? `Spot taker fee ${(fee * 100).toFixed(2)}% per side (venue pair metadata)` : "Spot taker fee 0.10% per side (VIP0, no fee-token discount)");
  else notes.push(`Perpetual taker fee ${(fee * 100).toFixed(3)}% per side${input.takerFeeRate ? " (provider contract metadata)" : " (default)"}`);
  const halfSpread = input.spreadPct !== null && input.spreadPct !== undefined ? input.spreadPct / 100 / 2 : null;
  const slippage = Math.max(DEFAULT_SLIPPAGE, halfSpread ?? 0);
  notes.push(halfSpread !== null ? "Slippage = max(0.05%, half measured spread)" : "Slippage 0.05% per side (assumed; spread not measured)");

  let fundingCost: number | null = null;
  if (input.marketType === "USDT_PERPETUAL") {
    if (input.fundingRate !== null && input.fundingRate !== undefined && input.fundingIntervalHours) {
      const intervals = holding / input.fundingIntervalHours;
      fundingCost = (input.side === "LONG" ? 1 : -1) * input.fundingRate * intervals * 100;
      notes.push(`Funding: current rate held constant for ${holding}h (${intervals.toFixed(1)} settlements); actual funding varies`);
    } else {
      notes.push("Funding unavailable: not included in costs");
    }
  }
  const roundTrip = (fee * 2 + slippage * 2) * 100 + Math.max(0, fundingCost ?? 0);
  return {
    marketType: input.marketType,
    feeRatePerSide: fee,
    slippageRatePerSide: slippage,
    fundingRatePerInterval: input.fundingRate ?? null,
    fundingIntervalHours: input.fundingIntervalHours ?? null,
    assumedHoldingHours: holding,
    estimatedFundingCostPct: fundingCost,
    roundTripCostPct: roundTrip,
    notes,
  };
}

/**
 * Reward/risk after costs. Costs are added to risk and subtracted from reward, both as % of entry.
 * Funding received (negative cost) is ignored rather than credited, to stay conservative.
 */
export function netRiskReward(entry: number, stop: number, target: number, costs: CostModel): number {
  const riskPct = Math.abs(entry - stop) / entry * 100;
  const rewardPct = Math.abs(target - entry) / entry * 100;
  const denominator = riskPct + costs.roundTripCostPct;
  return denominator > 0 ? (rewardPct - costs.roundTripCostPct) / denominator : 0;
}
