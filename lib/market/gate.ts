import { fetchJson, type Fetcher } from "./http";
import type { Candle, PriceValidation, SourceStatus } from "./types";

const GATE_TICKERS_URL = "https://api.gateio.ws/api/v4/spot/tickers";

export async function fetchGateTickers(
  fetcher: Fetcher = fetch
): Promise<{ prices: Map<string, number>; health: SourceStatus }> {
  try {
    const payload = await fetchJson(GATE_TICKERS_URL, {
      source: "Gate spot tickers",
      timeoutMs: 5_000,
      retries: 1,
      fetcher,
    });
    if (!Array.isArray(payload)) {
      return { prices: new Map(), health: { state: "failed", detail: "ticker payload was not an array" } };
    }

    const prices = new Map<string, number>();
    let malformed = 0;
    let duplicates = 0;
    for (const item of payload) {
      if (!item || typeof item !== "object") { malformed++; continue; }
      const row = item as Record<string, unknown>;
      const pair = typeof row.currency_pair === "string" ? row.currency_pair : "";
      if (pair && !pair.endsWith("_USDT")) continue;
      const last = typeof row.last === "string" || typeof row.last === "number" ? Number(row.last) : NaN;
      if (!pair || !Number.isFinite(last) || last <= 0) { malformed++; continue; }
      const symbol = pair.replace("_USDT", "USDT");
      if (prices.has(symbol)) { duplicates++; continue; }
      prices.set(symbol, last);
    }

    const degraded = malformed > 0 || duplicates > 0;
    return {
      prices,
      health: degraded
        ? { state: "degraded", detail: `${malformed} malformed and ${duplicates} duplicate rows ignored` }
        : { state: "ok" },
    };
  } catch (error) {
    return {
      prices: new Map(),
      health: { state: "failed", detail: error instanceof Error ? error.message : "request failed" },
    };
  }
}

function validPrice(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function validatePrice(
  binancePrice: number | null,
  gatePrice: number | null,
  completedCandles: Candle[],
  discrepancyLimit = 0.03
): PriceValidation {
  const completedClose = completedCandles.at(-1)?.close ?? null;
  const primary = validPrice(binancePrice)
    ? { price: binancePrice, priceSource: "binance_ticker" as const }
    : validPrice(completedClose)
      ? { price: completedClose, priceSource: "completed_candle" as const }
      : { price: null, priceSource: "none" as const };

  if (!validPrice(primary.price)) {
    return {
      ...primary,
      binancePrice: validPrice(binancePrice) ? binancePrice : null,
      gatePrice: validPrice(gatePrice) ? gatePrice : null,
      priceDiscrepancyPct: null,
      priceValidated: false,
      priceValidationStatus: "NO_VALID_PRICE",
    };
  }

  if (!validPrice(gatePrice)) {
    return {
      ...primary,
      binancePrice: validPrice(binancePrice) ? binancePrice : null,
      gatePrice: null,
      priceDiscrepancyPct: null,
      priceValidated: false,
      priceValidationStatus: validPrice(binancePrice) ? "GATE_UNAVAILABLE" : "BINANCE_ONLY",
    };
  }

  const priceDiscrepancyPct = Math.abs(primary.price - gatePrice) / gatePrice;
  if (priceDiscrepancyPct > discrepancyLimit) {
    return {
      ...primary,
      binancePrice: validPrice(binancePrice) ? binancePrice : null,
      gatePrice,
      priceDiscrepancyPct,
      priceValidated: false,
      priceValidationStatus: "PRICE_MISMATCH",
    };
  }

  return {
    ...primary,
    binancePrice: validPrice(binancePrice) ? binancePrice : null,
    gatePrice,
    priceDiscrepancyPct,
    priceValidated: primary.priceSource === "binance_ticker",
    priceValidationStatus: primary.priceSource === "binance_ticker" ? "VALIDATED" : "BINANCE_ONLY",
  };
}
