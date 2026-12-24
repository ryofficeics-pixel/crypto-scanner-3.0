import { describe, expect, it } from "vitest";
import { EMA, RSI } from "technicalindicators";
import type { Candle } from "@/lib/binance";
import { computeIndicators, emaSeries, lastAtr } from "@/lib/indicators";
import { computeIndicators as reference } from "../reference/indicators-6.9.1";
import { makeCandles } from "../helpers";

/** Deterministic LCG so failures reproduce. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

function walk(seed: number, count: number, options: { price?: number; vol?: number; flat?: number; tick?: number; zeroVolume?: number; drift?: number } = {}): Candle[] {
  const next = random(seed);
  const { vol = 0.01, flat = 0, tick = 0, zeroVolume = 0, drift = 0 } = options;
  let price = options.price ?? 100;
  const snap = (value: number) => (tick ? Math.max(tick, Math.round(value / tick) * tick) : value);
  return Array.from({ length: count }, (_, i) => {
    const open = price;
    const close = next() < flat ? open : snap(open * (1 + drift + (next() - 0.5) * vol * 2));
    price = close;
    return {
      openTime: i * 900_000, closeTime: i * 900_000 + 899_999, open, close,
      high: Math.max(open, close) * (1 + next() * vol / 2), low: Math.min(open, close) * (1 - next() * vol / 2),
      volume: next() < zeroVolume ? 0 : next() * 1e5,
    };
  });
}

/** `toEqual` on numbers uses Object.is, so this is bit-exact. */
const same = (candles: Candle[]) => expect(computeIndicators(candles)).toEqual(reference(candles));

describe("indicator kernel is bit-identical to technicalindicators", () => {
  it("matches at every history length, including warm-up", () => {
    const candles = walk(1, 260);
    for (let n = 0; n <= 260; n++) same(candles.slice(0, n));
  });

  it("matches across price scales, volatility, illiquid ticks and gaps in volume", () => {
    for (let seed = 1; seed <= 60; seed++) {
      same(walk(seed, 250));
      same(walk(seed, 250, { price: 3e-8, vol: 0.05 }));
      same(walk(seed, 250, { price: 90_000, vol: 0.2 }));
      same(walk(seed, 40 + seed * 3, { price: 0.0123, tick: 0.0001, flat: 0.6, zeroVolume: 0.5 }));
      same(walk(seed, 20 + seed, { drift: -0.02, vol: 0.02, flat: 0.3 }));
    }
  });

  it("matches on flat, one-directional and spike series (RSI 0/100, zero MACD, zero ranges)", () => {
    const line = (step: number, count: number) => makeCandles(count, 100, 0, 0).map((c, i) => ({ ...c, open: 100 + step * i, close: 100 + step * i, high: 101 + step * i, low: 99 + step * i }));
    for (const count of [15, 27, 31, 32, 34, 35, 60, 250]) for (const step of [0, 0.25, -0.25]) same(line(step, count));
    for (const at of [20, 40, 47, 48, 60]) {
      const falling = line(-0.25, 120).map((c, i) => (i === at ? { ...c, close: c.close + 20, high: c.high + 20 } : c));
      for (let n = at; n <= 120; n++) same(falling.slice(0, n));
    }
    const spike = walk(9, 250).map((c, i) => (i === 200 ? { ...c, high: c.high * 50, close: c.close * 40 } : c));
    same(spike);
  });

  it("keeps the library's edge-case behaviour (RSI of exactly 0 inside a window, zero EMA seed)", () => {
    // Quiet tape, one dip, crash (RSI rounds to 0.00), rebound: the library's window rescan stops at the 0.
    for (let seed = 1; seed <= 40; seed++) {
      const next = random(seed);
      const crash = 45 + Math.floor(next() * 8);
      const bounce = crash + 1 + Math.floor(next() * 8);
      let price = 1000;
      const dip = next() * 3e-3;
      const candles = Array.from({ length: 80 }, (_, i) => {
        price += i === crash ? -900 : i === bounce ? 900 * next() * 2 : i < crash ? (i > crash - 6 ? -dip * next() : (next() - 0.5) * 1e-3) : (next() - 0.5) * 1e-2;
        return { openTime: i, closeTime: i + 1, open: price, high: price * 1.001, low: price * 0.999, close: price, volume: 1 };
      });
      for (let n = 50; n <= 80; n++) same(candles.slice(0, n));
    }
    // RSI values that sit on a rounding tie (x.xx5).
    for (let up = 1; up < 20_000; up += 2) {
      const closes = [50_000, 50_000 + up, 30_000 + 2 * up, ...Array<number>(12).fill(30_000 + 2 * up)];
      const candles = closes.map((close, i) => ({ openTime: i, closeTime: i + 1, open: close, high: close, low: close, close, volume: 1 }));
      if (computeIndicators(candles).rsi !== RSI.calculate({ period: 14, values: closes }).at(-1)) throw new Error(`RSI rounding differs at ${up}`);
    }
    const values = [-1, 1, 3, 5, 2];
    expect(emaSeries(values, 2)).toEqual(EMA.calculate({ period: 2, values }));
  });

  it("emaSeries and lastAtr match on their own", () => {
    const candles = walk(5, 250);
    const closes = candles.map((c) => c.close);
    for (const period of [12, 20, 50, 200]) expect(emaSeries(closes, period)).toEqual(EMA.calculate({ period, values: closes }));
    expect(lastAtr(candles)).toBe(reference(candles).atr);
    expect(lastAtr(candles.slice(0, 14))).toBeNull();
  });
});
