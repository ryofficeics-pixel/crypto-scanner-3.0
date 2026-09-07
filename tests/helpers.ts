import type { Candle } from "@/lib/binance";

export function candle(index: number, close: number, high = close * 1.005, low = close * 0.995, volume = 1_000): Candle {
  const openTime = 1_700_000_000_000 + index * 3_600_000;
  return { openTime, open: close, high: Math.max(high, close), low: Math.min(low, close), close, volume, closeTime: openTime + 3_599_999 };
}

export function makeCandles(count = 250, start = 100, trendPerBar = 0.0005, wave = 0.012): Candle[] {
  const candles: Candle[] = [];
  let previous = start;
  for (let index = 0; index < count; index++) {
    const close = start * (1 + trendPerBar * index + Math.sin(index / 6) * wave);
    const openTime = 1_650_000_000_000 + index * 3_600_000;
    candles.push({
      openTime,
      open: previous,
      high: Math.max(previous, close) * 1.004,
      low: Math.min(previous, close) * 0.996,
      close,
      volume: 1_000 + (index % 17) * 80,
      closeTime: openTime + 3_599_999,
    });
    previous = close;
  }
  return candles;
}

export function scaleCandles(candles: Candle[], factor: number): Candle[] {
  return candles.map((item) => ({ ...item, open: item.open * factor, high: item.high * factor, low: item.low * factor, close: item.close * factor }));
}
