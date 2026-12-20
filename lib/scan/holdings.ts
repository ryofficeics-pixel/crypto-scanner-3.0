import { isUsdtSymbol } from "../market/types";

/**
 * Pinned holdings: always deep-scanned in every requested market, regardless of the liquidity funnel.
 * Analysis rules are unchanged; holdings only bypass candidate selection, never validation.
 * Override with env HOLDINGS="AAAUSDT,BBBUSDT" (empty string disables).
 */
export const DEFAULT_HOLDINGS = ["ZEREBROUSDT", "EVAAUSDT"] as const;
export const HOLDING_REASON = "Pinned holding";
const MAX_HOLDINGS = 10;

export function parseHoldings(raw: string | undefined = process.env.HOLDINGS): string[] {
  const source = raw === undefined ? [...DEFAULT_HOLDINGS] : raw.split(",");
  const symbols = source
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean)
    .map((item) => (item.endsWith("USDT") ? item : `${item}USDT`))
    .filter((item) => isUsdtSymbol(item));
  return [...new Set(symbols)].slice(0, MAX_HOLDINGS);
}
