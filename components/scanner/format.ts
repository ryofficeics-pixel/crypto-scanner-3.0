import type { ScanResult } from "@/lib/scoring";

export const NA = "n/a";

export function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  if (value >= 1_000) return value.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (value >= 1) return value.toFixed(3);
  if (value >= 0.01) return value.toFixed(4);
  return value.toPrecision(4);
}

/** Decimal places for a price axis, consistent with formatPrice. */
export function pricePrecision(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 2;
  if (value >= 1_000) return 2;
  if (value >= 1) return 3;
  if (value >= 0.01) return 4;
  return Math.min(10, Math.ceil(-Math.log10(value)) + 3);
}

/**
 * Chart price format that renders every label (last price, entry/stop/target lines, crosshair) with formatPrice,
 * so chart labels match the trade plan text exactly. Axis ticks share one precision so they stay aligned.
 */
export function chartPriceFormat(referencePrice: number) {
  const precision = pricePrecision(referencePrice);
  return {
    type: "custom" as const,
    minMove: 10 ** -precision,
    formatter: (value: number) => formatPrice(value),
    tickmarksFormatter: (values: number[]) => {
      const top = Math.max(...values.filter((value) => Number.isFinite(value) && value > 0));
      if (!Number.isFinite(top)) return values.map((value) => formatPrice(value));
      if (top >= 1_000) return values.map((value) => value.toLocaleString("en-US", { maximumFractionDigits: 0 }));
      const digits = top >= 1 ? 3 : top >= 0.01 ? 4 : pricePrecision(top);
      return values.map((value) => value.toFixed(digits));
    },
  };
}

export function pct(value: number | null | undefined, digits = 2, signed = true): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  return `${signed && value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

/** Fraction (0.123) to percent text. */
export function frac(value: number | null | undefined, digits = 1, signed = true): string {
  return value === null || value === undefined ? NA : pct(value * 100, digits, signed);
}

export function compact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NA;
  return Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function formatAge(iso: string | number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1_000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

export function formatTime(epochOrIso: number | string | undefined | null): string {
  if (epochOrIso === undefined || epochOrIso === null) return NA;
  const date = new Date(epochOrIso);
  if (Number.isNaN(date.getTime())) return NA;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function readable(value: string | null | undefined): string {
  if (!value) return NA;
  return value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function resultKey(result: ScanResult): string {
  return `${result.instrument?.exchange ?? "BINANCE"}:${result.marketType ?? "SPOT"}:${result.symbol}`;
}

export function baseAsset(result: ScanResult): string {
  return result.instrument?.baseAsset ?? result.symbol.replace(/USDT$/, "");
}

export function isPerp(result: ScanResult): boolean {
  return result.marketType === "USDT_PERPETUAL";
}

/** Spot is long-only: a SHORT direction on spot is never shown as actionable. */
export function displayDirection(result: ScanResult): "LONG" | "SHORT" | "NEUTRAL" {
  const direction = result.direction ?? (result.setup.direction === "LONG" ? "LONG" : "NEUTRAL");
  if (direction === "SHORT" && !isPerp(result)) return "NEUTRAL";
  return direction;
}

export function isActionable(result: ScanResult): boolean {
  return (result.status === "READY" || result.status === "WAITING_ENTRY") && displayDirection(result) !== "NEUTRAL";
}

export function missingEvidence(result: ScanResult): string[] {
  return (result.setup.evidenceDetail ?? []).filter((item) => item.status === "MISSING").map((item) => readable(item.family));
}

export function venueLabel(result: ScanResult): string {
  const exchange = result.instrument?.exchange ?? "BINANCE";
  return `${exchange === "GATE" ? "Gate" : "Binance"} ${isPerp(result) ? "perp" : "spot"}`;
}

const VALIDATION_TEXT: Record<string, string> = {
  VALIDATED: "Price cross-validated",
  BINANCE_ONLY: "Price not cross-validated (Binance only)",
  GATE_UNAVAILABLE: "Price not cross-validated (Gate unavailable)",
  PRICE_MISMATCH: "Price sources disagree",
  NO_VALID_PRICE: "No valid price",
  MARK_UNAVAILABLE: "Last price not checked against mark",
  GATE_ONLY: "Price not cross-validated (Gate only)",
};
export function validationText(status: string): string {
  return VALIDATION_TEXT[status] ?? readable(status);
}
