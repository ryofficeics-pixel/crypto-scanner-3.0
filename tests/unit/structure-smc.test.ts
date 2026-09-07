import { describe, expect, it } from "vitest";
import { computeSwingState, detectStructure, type Pivot } from "@/lib/zigzag";
import { findLiquidityZones } from "@/lib/smc";
import { candle } from "../helpers";

function pivot(index: number, price: number, type: Pivot["type"], confirmedAt = index + 1): Pivot {
  return { index, price, type, time: candle(index, price).closeTime, confirmedAt, confirmed: true };
}

describe("confirmed structure", () => {
  it("keeps the trailing extreme as developing, not confirmed", () => {
    const candles = [100, 103, 105, 102, 99, 102, 104].map((price, index) => candle(index, price));
    const swings = computeSwingState(candles, 2);
    expect(swings.developing?.confirmed).toBe(false);
    expect(swings.confirmed.every((item) => item.confirmedAt > item.index)).toBe(true);
    expect(swings.confirmed.some((item) => item.index === swings.developing?.index && item.type === swings.developing?.type)).toBe(false);
  });

  it("does not create BOS from a developing pivot", () => {
    const candles = [100, 103, 105, 106].map((price, index) => candle(index, price));
    const swings = computeSwingState(candles, 2);
    expect(swings.developing?.type).toBe("high");
    expect(detectStructure(candles, swings.confirmed).event).toBe("NONE");
  });

  it("requires a completed close beyond a confirmed level for BOS", () => {
    const candles = Array.from({ length: 9 }, (_, index) => candle(index, index === 8 ? 106 : 98));
    const pivots = [pivot(0, 90, "low"), pivot(2, 100, "high", 3), pivot(4, 95, "low", 5), pivot(6, 105, "high", 7)];
    expect(detectStructure(candles.slice(0, 8), pivots).event).toBe("NONE");
    expect(detectStructure(candles, pivots)).toMatchObject({ event: "BOS_BULLISH", level: 105, brokenAt: 8, confirmed: true });
  });

  it("labels an actual break against a downtrend as bullish CHoCH", () => {
    const candles = Array.from({ length: 9 }, (_, index) => candle(index, index === 8 ? 106 : 100));
    const pivots = [pivot(0, 100, "low"), pivot(2, 110, "high", 3), pivot(4, 95, "low", 5), pivot(6, 105, "high", 7)];
    expect(detectStructure(candles, pivots).event).toBe("CHOCH_BULLISH");
  });
});

describe("liquidity semantics", () => {
  const pivots = [pivot(0, 110, "high"), pivot(1, 90, "low"), pivot(2, 110.2, "high"), pivot(3, 90.1, "low")];

  it("places buy-side liquidity above highs and sell-side liquidity below lows", () => {
    const zones = findLiquidityZones(pivots);
    expect(zones.find((zone) => zone.type === "buy_side")?.level).toBeGreaterThan(100);
    expect(zones.find((zone) => zone.type === "sell_side")?.level).toBeLessThan(100);
  });

  it("records a sell-side sweep and reclaim from completed candles", () => {
    const candles = [candle(0, 100), candle(1, 100), candle(2, 100), candle(3, 100), candle(4, 91, 92, 89)];
    const zone = findLiquidityZones(pivots, candles).find((item) => item.type === "sell_side");
    expect(zone).toMatchObject({ swept: true, sweptIndex: 4, reclaimed: true, reclaimedIndex: 4 });
  });

  it("does not backdate a sweep to before the liquidity pool was confirmed", () => {
    const latePivots = [pivot(1, 90, "low", 3), pivot(3, 90.1, "low", 6)];
    const candles = Array.from({ length: 7 }, (_, index) => index === 4 ? candle(index, 91, 92, 89) : candle(index, 100));
    const zone = findLiquidityZones(latePivots, candles)[0];
    expect(zone.confirmedAt).toBe(6);
    expect(zone.swept).toBe(false);
  });
});
