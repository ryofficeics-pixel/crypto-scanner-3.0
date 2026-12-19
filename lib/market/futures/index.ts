import type { Fetcher } from "../http";
import type { SourceStatus } from "../types";
import { binanceUsdmProvider } from "./binance-usdm";
import { gateUsdtProvider } from "./gate-usdt";
import type { FuturesProvider, FuturesUniverse } from "./types";

export type FuturesProviderPreference = "auto" | "binance" | "gate";

export function providerPreference(raw: string | undefined): FuturesProviderPreference {
  return raw === "binance" || raw === "gate" ? raw : "auto";
}

export interface SelectedFuturesUniverse {
  provider: FuturesProvider | null;
  universe: FuturesUniverse | null;
  /** Health of every provider attempted, keyed by exchange. */
  attempts: Partial<Record<"BINANCE" | "GATE", SourceStatus>>;
}

/**
 * Pick ONE perpetual provider for the whole scan so instruments never mix exchanges silently.
 * auto: Binance USD-M first, Gate USDT perpetuals if Binance fails (e.g. HTTP 451 geo-restriction).
 */
export async function loadFuturesUniverse(
  preference: FuturesProviderPreference = "auto",
  fetcher: Fetcher = fetch,
  providers: { binance: FuturesProvider; gate: FuturesProvider } = { binance: binanceUsdmProvider, gate: gateUsdtProvider }
): Promise<SelectedFuturesUniverse> {
  const order = preference === "binance" ? [providers.binance] : preference === "gate" ? [providers.gate] : [providers.binance, providers.gate];
  const attempts: SelectedFuturesUniverse["attempts"] = {};
  for (const provider of order) {
    const universe = await provider.loadUniverse(fetcher);
    attempts[provider.exchange] = universe.health;
    if (universe.health.state === "ok" || universe.health.state === "degraded") return { provider, universe, attempts };
  }
  return { provider: null, universe: null, attempts };
}

export { binanceUsdmProvider, gateUsdtProvider };
export type { FuturesProvider, FuturesTicker, FuturesUniverse, OpenInterestPoint, FundingPoint } from "./types";
