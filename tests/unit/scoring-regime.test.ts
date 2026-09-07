import { describe, expect, it } from "vitest";
import { computeIndicators } from "@/lib/indicators";
import { classifyRegime } from "@/lib/regime";
import { scanSymbol } from "@/lib/scoring";
import { makeCandles, scaleCandles } from "../helpers";

function scan(scale = 1, funding = false) {
  const base = makeCandles(250, 100, 0.0005, 0.014);
  const candles = scaleCandles(base, scale);
  return scanSymbol("TESTUSDT", { m15: candles, h1: candles, h4: candles }, {
    priceChangePercent: 4,
    quoteVolume: 2_000_000,
    priceValidation: {
      price: candles.at(-1)!.close,
      priceSource: "binance_ticker",
      binancePrice: candles.at(-1)!.close,
      gatePrice: candles.at(-1)!.close,
      priceDiscrepancyPct: 0,
      priceValidated: true,
      priceValidationStatus: "VALIDATED",
    },
  }, funding ? { funding: { symbol: "TESTUSDT", fundingRate: -0.2, signal: "extreme_short" } } : {});
}

describe("scale-invariant scoring", () => {
  it("keeps regime, setup, trend strength, and score when price is scaled", () => {
    const normal = scan(1)!;
    const scaled = scan(1_000)!;
    expect(scaled.regime.regime).toBe(normal.regime.regime);
    expect(scaled.regime.trendStrength).toBeCloseTo(normal.regime.trendStrength, 8);
    expect(scaled.setup.type).toBe(normal.setup.type);
    expect(scaled.setup.qualityScore).toBe(normal.setup.qualityScore);
  });

  it("returns nulls instead of NaN for short history", () => {
    const indicators = computeIndicators(makeCandles(8));
    expect(indicators.ema200).toBeNull();
    expect(Object.values(indicators).some((value) => typeof value === "number" && Number.isNaN(value))).toBe(false);
  });

  it("keeps every numeric output finite", () => {
    const result = scan()!;
    const numbers = [result.price, result.entry, result.stopLoss, result.takeProfit1, result.takeProfit2, result.riskRewardT1, ...Object.values(result.setup.evidenceFamilies)];
    expect(numbers.every(Number.isFinite)).toBe(true);
  });

  it("does not let negative funding create a high-quality long setup by itself", () => {
    const flat = makeCandles(250, 100, 0, 0.0005);
    const result = scanSymbol("FLATUSDT", { m15: flat, h1: flat, h4: flat }, { priceChangePercent: 0, quoteVolume: 1_000_000 }, {
      funding: { symbol: "FLATUSDT", fundingRate: -0.2, signal: "extreme_short" },
    })!;
    expect(result.setup.qualityScore).toBeLessThan(55);
    expect(result.tier).toBe("NONE");
    expect(result.entryType).toBe("WAIT_FOR_CONFIRMATION");
    expect(result.entryTriggered).toBe(false);
  });

  it("represents correlated momentum indicators as one evidence family", () => {
    const result = scan()!;
    expect(result.flags.filter((flag) => flag.key === "momentum")).toHaveLength(1);
    expect(new Set(result.flags.map((flag) => flag.key)).size).toBe(result.flags.length);
  });

  it("classifies regime safely with short history", () => {
    const candles = makeCandles(8);
    expect(() => classifyRegime(candles, computeIndicators(candles))).not.toThrow();
  });
});
