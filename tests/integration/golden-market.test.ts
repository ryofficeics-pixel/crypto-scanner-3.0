import { describe, expect, it } from "vitest";
import fixtures from "../fixtures/golden-market.json";
import { computeIndicators } from "@/lib/indicators";
import type { Candle } from "@/lib/binance";

describe("real Binance golden fixtures", () => {
  for (const fixture of fixtures) {
    it(`parses ${fixture.symbol} ${fixture.interval} without invalid OHLC or NaN`, () => {
      const candles: Candle[] = fixture.candles.map(([openTime, open, high, low, close, volume, closeTime]) => ({ openTime, open, high, low, close, volume, closeTime }));
      expect(candles.every((candle) => candle.high >= Math.max(candle.open, candle.close) && candle.low <= Math.min(candle.open, candle.close))).toBe(true);
      expect(Object.values(computeIndicators(candles)).some((value) => typeof value === "number" && Number.isNaN(value))).toBe(false);
      expect(fixture.source).toContain("data-api.binance.vision");
    });
  }
});
