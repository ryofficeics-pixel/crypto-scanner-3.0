import { describe, expect, it } from "vitest";
import { invertCandles, scanSymbol } from "@/lib/scoring";
import { computeZigZag } from "@/lib/zigzag";
import { LIQUIDITY_PER_SIDE, STRUCTURE_PIVOTS } from "@/lib/structure-summary";
import type { PriceValidation } from "@/lib/market/types";
import { makeCandles } from "../helpers";

const validation = (price: number): PriceValidation => ({ price, priceSource: "futures_last", binancePrice: null, gatePrice: null, priceDiscrepancyPct: 0, priceValidated: true, priceValidationStatus: "VALIDATED" });
const candles = makeCandles(250, 100, 0.0003, 0.02);
const set = (c: typeof candles) => ({ m15: c, h1: c, h4: c });
const meta = (c: typeof candles) => ({ priceChangePercent: 1, quoteVolume: 5e6, priceValidation: validation(c.at(-1)!.close) });

describe("structure summary in scan results", () => {
  const long = scanSymbol("TESTUSDT", set(candles), meta(candles), { side: "LONG", marketType: "USDT_PERPETUAL" })!;
  const s = long.structure!;

  it("exposes the engine's confirmed 4h pivots in real prices", () => {
    const pivots = computeZigZag(candles, 2.5).slice(-STRUCTURE_PIVOTS);
    expect(s.timeframe).toBe("4h");
    expect(s.pivots.length).toBe(pivots.length);
    expect(s.pivots.length).toBeGreaterThan(0);
    s.pivots.forEach((pivot, index) => {
      expect(pivot.type).toBe(pivots[index].type);
      expect(pivot.price).toBe(pivots[index].price);
      expect(pivot.confirmedTime).toBeGreaterThanOrEqual(pivot.time);
    });
  });

  it("agrees with the legacy structure fields used by the signal", () => {
    expect(s.event).toBe(long.structureEvent);
    expect(s.trend).toBe(long.trend4h);
    if (s.event === "NONE") { expect(s.eventLevel).toBeNull(); expect(s.eventTime).toBeNull(); }
    else { expect(s.eventLevel).toBeGreaterThan(0); expect(s.eventTime).toBeGreaterThan(0); }
  });

  it("lists at most N liquidity pools per side, ascending, swept/reclaimed timestamps only when true", () => {
    const above = s.liquidity.filter((pool) => pool.level >= long.price);
    const below = s.liquidity.filter((pool) => pool.level < long.price);
    expect(above.length).toBeLessThanOrEqual(LIQUIDITY_PER_SIDE);
    expect(below.length).toBeLessThanOrEqual(LIQUIDITY_PER_SIDE);
    expect(s.liquidity.map((pool) => pool.level)).toEqual([...s.liquidity.map((pool) => pool.level)].sort((a, b) => a - b));
    for (const pool of s.liquidity) {
      expect(pool.sweptTime === null).toBe(!pool.swept);
      if (!pool.swept) expect(pool.reclaimed).toBe(false);
      expect(pool.reclaimedTime === null).toBe(!pool.reclaimed);
    }
  });

  it("maps SHORT (reciprocal view) structure back to real prices with sides swapped", () => {
    const mirrored = invertCandles(candles);
    const short = scanSymbol("TESTUSDT", set(mirrored), meta(mirrored), { side: "SHORT", marketType: "USDT_PERPETUAL" })!;
    const m = short.structure!;
    expect(m.analysisSide).toBe("SHORT");
    expect(m.pivots.length).toBe(s.pivots.length);
    m.pivots.forEach((pivot, index) => {
      expect(pivot.type).toBe(s.pivots[index].type === "high" ? "low" : "high");
      expect(pivot.price).toBeCloseTo(1 / s.pivots[index].price, 10);
      expect(pivot.time).toBe(s.pivots[index].time);
    });
    expect(m.event).toBe(short.structureEvent);
    expect(m.trend).toBe(short.trend4h);
    for (const pool of m.liquidity) expect(pool.level).toBeGreaterThan(0);
  });
});

describe("structure for pinned holdings through the scan pipeline", () => {
  it("ZEREBRO and EVAA results carry structure in every market", async () => {
    const { runScan } = await import("@/lib/scan/run-scan");
    const { mockMarket } = await import("../mock-market");
    const now = Date.UTC(2026, 11, 19, 12);
    const holdings = ["ZEREBROUSDT", "EVAAUSDT"];
    for (const market of ["spot", "futures"] as const) {
      const { fetcher } = mockMarket({ symbols: 30, gateOnly: holdings }, now);
      const { body } = await runScan({ market, limit: 20, futuresProvider: "auto" }, { fetcher, now: () => now, holdings });
      const results = (body as { results: Array<{ symbol: string; holding?: boolean; structure?: { timeframe: string; pivots: unknown[] } }> }).results;
      for (const symbol of holdings) {
        const result = results.find((item) => item.symbol === symbol && item.holding);
        expect(result, `${market} ${symbol}`).toBeDefined();
        expect(result!.structure?.timeframe).toBe("4h");
        expect(Array.isArray(result!.structure?.pivots)).toBe(true);
      }
    }
  }, 30_000);
});
