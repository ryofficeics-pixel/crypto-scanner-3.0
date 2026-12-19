import { describe, expect, it } from "vitest";
import { computeMarketContext, invertCandles, scanPerpetual, scanSymbol } from "@/lib/scoring";
import type { PriceValidation } from "@/lib/market/types";
import { makeCandles } from "../helpers";

function validation(price: number): PriceValidation {
  return { price, priceSource: "futures_last", binancePrice: null, gatePrice: null, priceDiscrepancyPct: 0, priceValidated: true, priceValidationStatus: "VALIDATED" };
}

const up = makeCandles(250, 100, 0.0005, 0.014);
const set = (candles: typeof up) => ({ m15: candles, h1: candles, h4: candles });

describe("direction rules", () => {
  it("refuses to build a spot short", () => {
    expect(() => scanSymbol("TESTUSDT", set(up), { priceChangePercent: 0, quoteVolume: 2e6 }, { side: "SHORT", marketType: "SPOT" })).toThrow(/Spot SHORT/);
  });

  it("mirrors exactly: SHORT on reciprocal candles equals LONG on the originals", () => {
    const long = scanSymbol("TESTUSDT", set(up), { priceChangePercent: 4, quoteVolume: 2e6, priceValidation: validation(up.at(-1)!.close) }, { side: "LONG", marketType: "USDT_PERPETUAL" })!;
    const mirrored = invertCandles(up);
    const short = scanSymbol("TESTUSDT", set(mirrored), { priceChangePercent: 4, quoteVolume: 2e6, priceValidation: validation(mirrored.at(-1)!.close) }, { side: "SHORT", marketType: "USDT_PERPETUAL" })!;
    expect(short.setup.type).toBe(long.setup.type);
    expect(short.setup.qualityScore).toBe(long.setup.qualityScore);
    for (const family of Object.keys(long.setup.evidenceFamilies) as Array<keyof typeof long.setup.evidenceFamilies>) {
      expect(short.setup.evidenceFamilies[family]).toBeCloseTo(long.setup.evidenceFamilies[family], 6);
    }
    expect(short.entry).toBeCloseTo(1 / long.entry, 12);
    expect(short.stopLoss).toBeCloseTo(1 / long.stopLoss, 12);
    expect(short.structureEvent.replace("BEARISH", "X")).toBe(long.structureEvent.replace("BULLISH", "X"));
  });

  it("places short stops above entry and targets below", () => {
    const down = invertCandles(up);
    const short = scanSymbol("TESTUSDT", set(down), { priceChangePercent: -4, quoteVolume: 2e6, priceValidation: validation(down.at(-1)!.close) }, { side: "SHORT", marketType: "USDT_PERPETUAL" })!;
    expect(short.stopLoss).toBeGreaterThan(short.entry);
    expect(short.takeProfit1).toBeLessThan(short.entry);
    expect(short.riskRewardT1).toBeCloseTo((short.entry - short.takeProfit1) / (short.stopLoss - short.entry), 10);
  });

  it("evaluates BTC context for shorts on mirrored BTC candles", () => {
    const btcUp = { h1: up, h4: up };
    expect(computeMarketContext(btcUp, "SHORT").side).toBe("SHORT");
    expect(computeMarketContext(btcUp, "SHORT").riskMode).not.toBe("RISK_ON");
  });

  it("returns one direction per perpetual and never both", () => {
    const result = scanPerpetual("TESTUSDT", set(up), { priceChangePercent: 4, quoteVolume: 2e6, priceValidation: validation(up.at(-1)!.close) }, { contexts: {} })!;
    expect(["LONG", "SHORT", "NEUTRAL"]).toContain(result.direction);
    expect(result.alternative).not.toBeNull();
    if (result.direction === "NEUTRAL") expect(result.entryType).toBe("WAIT_FOR_CONFIRMATION");
  });
});

describe("evidence semantics", () => {
  const meta = { priceChangePercent: 4, quoteVolume: 2e6, priceValidation: { ...validation(up.at(-1)!.close), priceSource: "binance_ticker" as const } };

  it("missing funding never scores above neutral funding", () => {
    const missing = scanSymbol("TESTUSDT", set(up), meta)!;
    const neutral = scanSymbol("TESTUSDT", set(up), meta, { funding: { symbol: "TESTUSDT", fundingRate: 0.01, signal: "neutral" } })!;
    expect(missing.setup.evidenceFamilies.derivatives).toBeLessThan(neutral.setup.evidenceFamilies.derivatives);
    expect(missing.setup.qualityScore).toBeLessThanOrEqual(neutral.setup.qualityScore);
    expect(missing.setup.evidenceDetail!.find((item) => item.family === "derivatives")!.status).toBe("MISSING");
  });

  it("missing BTC context scores below a neutral BTC context", () => {
    const missing = scanSymbol("TESTUSDT", set(up), meta)!;
    const neutral = scanSymbol("TESTUSDT", set(up), meta, { marketContext: { riskMode: "NEUTRAL", btcTrend1h: "range", btcTrend4h: "range", btcVolatility: "normal", reason: "ok", available: true } })!;
    expect(missing.setup.evidenceFamilies.marketContext).toBeLessThan(neutral.setup.evidenceFamilies.marketContext);
  });

  it("explains the score with contributions that match weights and values", () => {
    const result = scanSymbol("TESTUSDT", set(up), meta)!;
    for (const item of result.setup.evidenceDetail!) expect(item.contribution).toBeCloseTo(item.score * item.weight * 100, 10);
    expect(result.setup.scoreExplanation).toMatch(/not a probability/);
    expect(result.signalId).toMatch(/^[0-9a-f]{8}$/);
  });

  it("blocks when two core evidence families are missing", () => {
    const short = makeCandles(10, 100, 0.0005, 0.014);
    const result = scanSymbol("TESTUSDT", set(short), { ...meta, priceValidation: { ...meta.priceValidation, price: short.at(-1)!.close } })!;
    expect(result.tier).toBe("NONE");
    expect(result.setup.blockers.join(" ")).toMatch(/Insufficient evidence coverage/);
    expect(result.setup.evidenceCoverage).toBeLessThan(0.6);
  });

  it("is deterministic for identical inputs", () => {
    const a = scanSymbol("TESTUSDT", set(up), meta, { now: 1 });
    const b = scanSymbol("TESTUSDT", set(up), meta, { now: 1 });
    expect(a).toEqual(b);
  });

  it("ablation renormalizes remaining weights", () => {
    const result = scanSymbol("TESTUSDT", set(up), meta, { ablate: ["derivatives"] })!;
    const weights = result.setup.evidenceDetail!.map((item) => item.weight);
    if (weights.some((weight) => weight > 0)) {
      expect(weights.reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1, 10);
      expect(result.setup.evidenceDetail!.find((item) => item.family === "derivatives")!.weight).toBe(0);
    }
  });
});
