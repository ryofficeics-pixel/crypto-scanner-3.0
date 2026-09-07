export { fetchGateTickers as getGateTickers, validatePrice } from "./market/gate";
export type { PriceSource, PriceValidation, PriceValidationStatus } from "./market/types";

export function compareExchangePrice(
  scannerPrice: number,
  gatePrice: number,
  threshold = 0.03
): { match: boolean; discrepancyPct: number } {
  if (!Number.isFinite(scannerPrice) || scannerPrice <= 0 || !Number.isFinite(gatePrice) || gatePrice <= 0) {
    return { match: false, discrepancyPct: Number.POSITIVE_INFINITY };
  }
  const discrepancyPct = Math.abs(scannerPrice - gatePrice) / gatePrice;
  return { match: discrepancyPct <= threshold, discrepancyPct };
}
