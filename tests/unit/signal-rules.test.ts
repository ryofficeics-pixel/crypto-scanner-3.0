import { describe, expect, it } from "vitest";
import { btcRegimeFromDaily, dailyFromIntraday } from "@/lib/analytics/btc-regime";
import { scanSymbol, V600_RULES } from "@/lib/scoring";
import type { Candle } from "@/lib/market/types";
import type { PriceValidation } from "@/lib/market/types";
import { makeCandles } from "../helpers";

const DAY = 86_400_000;
const daily = (closes: number[], start = Date.UTC(2026, 0, 1)): Candle[] =>
  closes.map((close, i) => ({ openTime: start + i * DAY, open: close, high: close, low: close, close, volume: 1, closeTime: start + (i + 1) * DAY - 1 }));

describe("BTC regime (daily close vs SMA100)", () => {
  const up = daily(Array.from({ length: 120 }, (_, i) => 100 + i));
  const at = up.at(-1)!.closeTime + 1;
  it("reports above/below from completed days only", () => {
    expect(btcRegimeFromDaily(up, at)?.aboveSma100).toBe(true);
    const down = daily(Array.from({ length: 120 }, (_, i) => 300 - i));
    expect(btcRegimeFromDaily(down, down.at(-1)!.closeTime + 1)?.aboveSma100).toBe(false);
    // A day that has not closed yet is ignored.
    expect(btcRegimeFromDaily(up, up.at(-1)!.closeTime - 1)?.asOf).toBe(up.at(-2)!.closeTime);
  });
  it("fails closed on short, gapped or stale history", () => {
    expect(btcRegimeFromDaily(up.slice(-99), at)).toBeNull();
    expect(btcRegimeFromDaily([...up.slice(0, 60), ...up.slice(61)], at)).toBeNull();
    expect(btcRegimeFromDaily(up, at + 3 * DAY)).toBeNull();
  });
  it("aggregates only complete UTC days", () => {
    const hourly: Candle[] = Array.from({ length: 50 }, (_, i) => ({ openTime: Date.UTC(2026, 0, 1) + i * 3_600_000, open: i, high: i + 1, low: i - 1, close: i + 0.5, volume: 1, closeTime: Date.UTC(2026, 0, 1) + (i + 1) * 3_600_000 - 1 }));
    const days = dailyFromIntraday(hourly, 3_600_000);
    expect(days).toHaveLength(2);
    expect(days[0]).toMatchObject({ open: 0, close: 23.5, high: 24, low: -1, volume: 24 });
  });
});

describe("rule set H2: BTC regime gate", () => {
  const validation = (price: number): PriceValidation => ({ price, priceSource: "futures_last", binancePrice: null, gatePrice: null, priceDiscrepancyPct: 0, priceValidated: true, priceValidationStatus: "VALIDATED" });
  const candles = makeCandles(250, 100, 0.0005, 0.014);
  const set = { m15: candles, h1: candles, h4: candles };
  const meta = { priceChangePercent: 2, quoteVolume: 5e6, priceValidation: validation(candles.at(-1)!.close) };
  const regime = (aboveSma100: boolean) => ({ aboveSma100, close: 1, sma100: 1, asOf: 0 });
  it("blocks longs below SMA100, shorts above it, and everything when unavailable", () => {
    const longBelow = scanSymbol("TESTUSDT", set, meta, { side: "LONG", marketType: "USDT_PERPETUAL", rules: { btcRegimeGate: true }, btcRegime: regime(false) })!;
    expect(longBelow.setup.blockers.join()).toMatch(/longs blocked/);
    expect(longBelow.tier).toBe("NONE");
    const shortAbove = scanSymbol("TESTUSDT", set, meta, { side: "SHORT", marketType: "USDT_PERPETUAL", rules: { btcRegimeGate: true }, btcRegime: regime(true) })!;
    expect(shortAbove.setup.blockers.join()).toMatch(/shorts blocked/);
    const unknown = scanSymbol("TESTUSDT", set, meta, { side: "LONG", marketType: "SPOT", rules: { btcRegimeGate: true }, btcRegime: null })!;
    expect(unknown.setup.blockers.join()).toMatch(/regime unavailable/);
    const off = scanSymbol("TESTUSDT", set, meta, { side: "LONG", marketType: "SPOT", rules: V600_RULES, btcRegime: null })!;
    expect(off.setup.blockers.join()).not.toMatch(/regime/);
  });
});

describe("rule set H1: LSR recency", () => {
  it("never classifies more LSR setups than v6.0.0 on the same data", () => {
    const validation = (price: number): PriceValidation => ({ price, priceSource: "completed_candle", binancePrice: null, gatePrice: null, priceDiscrepancyPct: null, priceValidated: false, priceValidationStatus: "BINANCE_ONLY" });
    let base = 0, fresh = 0;
    for (let seed = 0; seed < 12; seed++) {
      const candles = makeCandles(250, 100, (seed % 5 - 2) * 0.0004, 0.012 + (seed % 3) * 0.004);
      const set = { m15: candles, h1: candles, h4: candles };
      const meta = { priceChangePercent: 0, quoteVolume: 5e6, priceValidation: validation(candles.at(-1)!.close) };
      if (scanSymbol("TESTUSDT", set, meta, { rules: V600_RULES })!.setup.type === "LIQUIDITY_SWEEP_REVERSAL") base++;
      if (scanSymbol("TESTUSDT", set, meta, { rules: { lsrRecencyBars: 6 } })!.setup.type === "LIQUIDITY_SWEEP_REVERSAL") fresh++;
    }
    expect(fresh).toBeLessThanOrEqual(base);
  });
});
