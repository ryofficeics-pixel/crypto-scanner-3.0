import type { Candle } from "../market/types";
import { fetchJson, type Fetcher } from "../market/http";
import { parseDailyRow } from "../strategies/extreme-live";

const DAY = 86_400_000;
export const BTC_REGIME_SMA_DAYS = 100;

/** BTC daily trend state: completed daily close vs its 100-day simple average. */
export interface BtcRegime {
  aboveSma100: boolean;
  close: number;
  sma100: number;
  /** Close time (epoch ms) of the last completed daily candle used. */
  asOf: number;
}

/**
 * Point-in-time BTC regime from completed daily candles (close time <= `at`). Fails closed (null) on fewer than 100
 * days, a missing day inside the window, non-finite prices, or a last completed day older than 2 days.
 */
export function btcRegimeFromDaily(daily: Candle[], at: number): BtcRegime | null {
  const done = daily.filter((candle) => candle.closeTime <= at);
  if (done.length < BTC_REGIME_SMA_DAYS) return null;
  const window = done.slice(-BTC_REGIME_SMA_DAYS);
  for (let i = 1; i < window.length; i++) if (window[i].openTime - window[i - 1].openTime !== DAY) return null;
  if (!window.every((candle) => Number.isFinite(candle.close) && candle.close > 0)) return null;
  const last = window.at(-1)!;
  if (at - last.closeTime > 2 * DAY) return null;
  const sma100 = window.reduce((sum, candle) => sum + candle.close, 0) / window.length;
  return { aboveSma100: last.close > sma100, close: last.close, sma100, asOf: last.closeTime };
}

/** Aggregate intraday candles into complete UTC days (research only; production fetches native daily candles). */
export function dailyFromIntraday(candles: Candle[], intervalMs: number): Candle[] {
  const perDay = DAY / intervalMs;
  const days: Candle[] = [];
  let bucket: Candle[] = [];
  const flush = () => {
    if (bucket.length === perDay) {
      days.push({
        openTime: bucket[0].openTime, open: bucket[0].open, close: bucket.at(-1)!.close,
        high: Math.max(...bucket.map((c) => c.high)), low: Math.min(...bucket.map((c) => c.low)),
        volume: bucket.reduce((sum, c) => sum + c.volume, 0), closeTime: bucket[0].openTime + DAY - 1,
      });
    }
    bucket = [];
  };
  for (const candle of candles) {
    if (bucket.length && Math.floor(candle.openTime / DAY) !== Math.floor(bucket[0].openTime / DAY)) flush();
    bucket.push(candle);
  }
  flush();
  return days;
}

/** Production: BTC regime from Binance spot daily candles (one request). Returns null on any failure (gate then blocks). */
export async function getBtcRegime(fetcher: Fetcher = fetch, now = Date.now()): Promise<BtcRegime | null> {
  const payload = await fetchJson("https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=130", { source: "Binance BTC daily", timeoutMs: 6_000, retries: 1, fetcher });
  if (!Array.isArray(payload)) return null;
  const candles: Candle[] = payload.map(parseDailyRow).filter((bar): bar is NonNullable<typeof bar> => bar !== null)
    .map((bar) => ({ openTime: bar.openTime, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: 0, closeTime: bar.openTime + DAY - 1 }));
  return btcRegimeFromDaily(candles, now);
}
