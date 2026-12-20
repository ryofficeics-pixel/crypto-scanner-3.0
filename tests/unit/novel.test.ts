import { describe, expect, it } from "vitest";
import { buildPanel, type DailyBar } from "@/lib/strategies/extreme";
import { carryState, listingSetup, squeezeSetup, volScaledTrendWeight, weekendFadeSignal } from "@/lib/strategies/novel";
import { dailyFunding, evaluateCarry, getCarrySignal, CARRY_UNIVERSE } from "@/lib/strategies/carry-live";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 4); // Sunday
const bars = (closes: number[], volume = (i: number) => 1e6): DailyBar[] => closes.map((close, i) => ({ openTime: T0 + i * DAY, open: i ? closes[i - 1] : close, high: close * 1.01, low: close * 0.99, close, quoteVolume: volume(i) }));

describe("novel rules", () => {
  it("vol-scaled trend: 0 below SMA100, capped at 1 above", () => {
    const up = buildPanel({ BTCUSDT: bars(Array.from({ length: 150 }, (_, i) => 100 * 1.001 ** i)) });
    const down = buildPanel({ BTCUSDT: bars(Array.from({ length: 150 }, (_, i) => 200 - i)) });
    expect(volScaledTrendWeight(up.close[0], 149)).toBe(1);
    expect(volScaledTrendWeight(down.close[0], 149)).toBe(0);
    expect(volScaledTrendWeight(up.close[0], 50)).toBe(0);
  });
  it("carry state uses hysteresis and fails closed on missing funding", () => {
    expect(carryState(0.001, false)).toBe(true);
    expect(carryState(0.0005, false)).toBe(false);
    expect(carryState(0.0005, true)).toBe(true);
    expect(carryState(-0.0001, true)).toBe(false);
    expect(carryState(NaN, true)).toBe(false);
  });
  it("squeeze and listing setups require every condition", () => {
    expect(squeezeSetup([100, 100, 100, 85], [1, 1, 1, 1.2], [0, 0, 0, -0.0001], 3)).toBe(true);
    expect(squeezeSetup([100, 100, 100, 85], [1, 1, 1, 1.2], [0, 0, 0, 0.0001], 3)).toBe(false);
    const n = 70; const qv = Array.from({ length: n }, (_, i) => (i === n - 1 ? 300_000 : 50_000));
    const close = Array.from({ length: n }, () => 1.1); const open = Array.from({ length: n }, () => 1);
    expect(listingSetup(open, close, qv, n - 1)).toBe(true);
    expect(listingSetup(open, close, qv.map((v, i) => (i === 50 ? NaN : v)), n - 1)).toBe(false);
  });
  it("weekend fade fires only on Sunday with a large, thin-volume move", () => {
    const closes = Array.from({ length: 50 }, () => 100);
    closes[48] = 94; // T0 is a Sunday, so index 49 is a Sunday
    closes[49] = 94;
    const panel = buildPanel({ BTCUSDT: bars(closes, (i) => (i >= 48 ? 5e5 : 1e6)) });
    expect(new Date(panel.dates[49]).getUTCDay()).toBe(0);
    expect(weekendFadeSignal(panel, 0, 49)).toBe(1);
    expect(weekendFadeSignal(panel, 0, 48)).toBe(0);
  });
});

describe("carry live", () => {
  const now = Date.UTC(2026, 11, 20, 5);
  const settle = (days: number, rate: number) => Array.from({ length: days * 3 }, (_, i) => ({ time: Date.UTC(2026, 11, 20) - days * DAY + (i + 1) * 8 * 3_600_000, rate }));
  it("buckets settlements by UTC day and excludes today", () => {
    const days = dailyFunding(settle(5, 0.0004), now);
    expect(days).toHaveLength(5);
    expect(days.at(-1)!.sum).toBeCloseTo(0.0012, 10);
    expect(evaluateCarry("XUSDT", days, now, "GATE").on).toBe(true);
    expect(evaluateCarry("XUSDT", dailyFunding(settle(5, 0.0001), now), now, "GATE").on).toBe(false);
  });
  it("fails closed per symbol and whole-list when most data is missing", async () => {
    const good = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("binance")) return new Response("{}", { status: 451 });
      if (url.includes("BTC_USDT")) return new Response("[]", { status: 200 });
      return new Response(JSON.stringify(settle(10, 0.0004).map((s) => ({ t: s.time / 1000, r: String(s.rate) }))), { status: 200 });
    }) as typeof fetch;
    const signal = await getCarrySignal(good, now);
    expect(signal.rows.find((r) => r.symbol === "BTCUSDT")?.ok).toBe(false);
    expect(signal.picks).toHaveLength(4);
    const bad = (async () => new Response("{}", { status: 500 })) as typeof fetch;
    await expect(getCarrySignal(bad, now)).rejects.toThrow(/unavailable/);
    expect(CARRY_UNIVERSE).toHaveLength(25);
  });
});
