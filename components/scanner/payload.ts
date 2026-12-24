import type { ScanResponse } from "./types";

const SCHEMA_VERSION = 2;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function isResult(value: unknown): boolean {
  if (!isObject(value) || typeof value.symbol !== "string" || typeof value.status !== "string") return false;
  const { setup, regime, marketContext, pattern, candidateReasons } = value;
  return isObject(setup) && Array.isArray(setup.blockers) && Array.isArray(setup.warnings) && isObject(setup.evidenceFamilies)
    && isObject(regime) && isObject(marketContext) && isObject(pattern) && Array.isArray(candidateReasons);
}

/**
 * Structure the views rely on. A cached scan from another version, a truncated entry or a proxy's 200 page is
 * discarded instead of rendered: rendering one would crash the app again on every load.
 */
export function isScanResponse(value: unknown): value is ScanResponse {
  return isObject(value)
    && (value.schemaVersion === undefined || value.schemaVersion === SCHEMA_VERSION)
    && typeof value.scannedAt === "string" && !Number.isNaN(Date.parse(value.scannedAt))
    && isObject(value.sourceHealth) && Array.isArray(value.announcements)
    && Array.isArray(value.results) && value.results.every(isResult);
}
