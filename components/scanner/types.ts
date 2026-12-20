import type { ScanResult } from "@/lib/scoring";
import type { SourceHealth } from "@/lib/market/types";
import type { ListingAnnouncement } from "@/lib/announcements";
import type { BreadthSnapshot } from "@/lib/analytics/breadth";
import type { MarketContext } from "@/lib/scoring";
import type { CarrySignal } from "@/lib/strategies/carry-live";
import type { ExtremeSignal } from "@/lib/strategies/extreme-live";

export type ScanMarket = "spot" | "futures" | "combined";

export interface ScanResponse {
  schemaVersion?: number;
  signalVersion?: string;
  market?: ScanMarket;
  scannedAt: string;
  durationMs: number;
  candidateUniverseCount: number;
  futuresUniverseCount?: number;
  deepScanCount: number;
  successfulScanCount: number;
  failedScanCount: number;
  sourceHealth: SourceHealth;
  futuresProvider?: string | null;
  announcements: ListingAnnouncement[];
  breadth?: BreadthSnapshot | null;
  marketContext?: { btc: MarketContext | null; eth: MarketContext | null };
  failures?: string[];
  failureDetails?: Array<{ symbol: string; marketType: "SPOT" | "USDT_PERPETUAL"; category: string; message: string }>;
  requestStats?: { total: number };
  results: ScanResult[];
}

export type ExtremeResponse = ExtremeSignal;
export type CarryResponse = CarrySignal;

export type View = "overview" | "opportunities" | "scanner" | "holdings" | "more" | "research" | "context" | "announcements" | "diagnostics" | "settings";
export const PRIMARY_VIEWS: View[] = ["overview", "opportunities", "scanner", "holdings", "more"];
export const MORE_VIEWS: View[] = ["research", "context", "announcements", "diagnostics", "settings"];
export const VIEW_LABEL: Record<View, string> = {
  overview: "Overview", opportunities: "Opportunities", scanner: "Scanner", holdings: "Holdings", more: "More",
  research: "Research", context: "Market context", announcements: "Announcements", diagnostics: "Diagnostics", settings: "Settings",
};
