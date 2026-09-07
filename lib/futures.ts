import { fetchJson } from "./market/http";
import type { SourceStatus } from "./market/types";

export interface FundingRate {
  symbol: string;
  fundingRate: number;
  signal: "extreme_short" | "extreme_long" | "moderate" | "neutral";
}

export async function getFundingSignals(): Promise<{ rates: Map<string, FundingRate>; health: SourceStatus }> {
  try {
    const payload = await fetchJson("https://fapi.binance.com/fapi/v1/premiumIndex", {
      source: "Binance futures funding",
      timeoutMs: 5_000,
      retries: 1,
    });
    if (!Array.isArray(payload)) {
      return { rates: new Map(), health: { state: "failed", detail: "funding payload was not an array" } };
    }

    const rates = new Map<string, FundingRate>();
    let malformed = 0;
    for (const item of payload) {
      if (!item || typeof item !== "object") { malformed++; continue; }
      const row = item as Record<string, unknown>;
      const symbol = typeof row.symbol === "string" ? row.symbol : "";
      const raw = typeof row.lastFundingRate === "string" || typeof row.lastFundingRate === "number"
        ? Number(row.lastFundingRate) * 100
        : NaN;
      if (!symbol.endsWith("USDT") || !Number.isFinite(raw) || rates.has(symbol)) { malformed++; continue; }
      const signal: FundingRate["signal"] = raw < -0.1
        ? "extreme_short"
        : raw > 0.1
          ? "extreme_long"
          : Math.abs(raw) > 0.05 ? "moderate" : "neutral";
      rates.set(symbol, { symbol, fundingRate: raw, signal });
    }
    return {
      rates,
      health: malformed > 0
        ? { state: "degraded", detail: `${malformed} malformed or duplicate funding rows ignored` }
        : { state: "ok" },
    };
  } catch (error) {
    return {
      rates: new Map(),
      health: { state: "failed", detail: error instanceof Error ? error.message : "request failed" },
    };
  }
}
