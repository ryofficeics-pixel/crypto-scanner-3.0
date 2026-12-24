import type { ScanResponse, ScanMarket } from "./types";

export const SOURCE_NAME: Record<string, string> = { binanceSpot: "Binance spot", futures: "Perpetuals", binanceFutures: "Binance USD-M", gateSpot: "Gate spot", spotInstruments: "Spot metadata", announcements: "Listings", btcDaily: "BTC daily regime", tokenizedStocks: "Tokenized-stock filter" };

export type HealthLevel = "ok" | "degraded" | "failed" | "loading";
export interface Health { level: HealthLevel; label: string; reasons: string[] }

/** Overall scan status. Never "ok" when a required source failed, the scan errored, or data is stale/cached. */
export function scanHealth(market: ScanMarket, data: ScanResponse | null, error: string | null, loading: boolean, stale: boolean, fromCache: boolean, online: boolean): Health {
  const reasons: string[] = [];
  if (!online) reasons.push("Device is offline");
  if (error) reasons.push(`Last scan failed: ${error}`);
  if (!data) return { level: error || !online ? "failed" : "loading", label: error || !online ? "Unavailable" : "Scanning", reasons };
  const h = data.sourceHealth;
  const required = market === "spot" ? [h.binanceSpot] : market === "futures" ? [h.futures] : [h.binanceSpot, h.futures];
  if (required.some((status) => status && status.state === "failed")) reasons.push("A required market-data source failed");
  if (data.successfulScanCount === 0) reasons.push("No instrument scanned successfully");
  const failed = reasons.length > 0 && (required.some((status) => status?.state === "failed") || data.successfulScanCount === 0);
  if (stale) reasons.push("Data is older than 10 minutes");
  if (fromCache) reasons.push(loading ? "Showing cached scan while refreshing" : "Showing cached scan");
  if (data.failedScanCount > 0) reasons.push(`${data.failedScanCount} instrument scans failed`);
  const optional = Object.entries(h).filter(([, status]) => status && (status.state === "degraded" || status.state === "stale" || status.state === "failed"));
  if (optional.length > 0) reasons.push(`Degraded sources: ${optional.map(([name]) => SOURCE_NAME[name] ?? name).join(", ")}`);
  if (failed) return { level: "failed", label: "Failed", reasons };
  if (reasons.length > 0) return { level: "degraded", label: "Degraded", reasons };
  return { level: "ok", label: "Healthy", reasons };
}
