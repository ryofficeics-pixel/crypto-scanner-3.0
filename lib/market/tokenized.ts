import { errorMessage, fetchJson, type Fetcher } from "./http";
import type { SourceStatus } from "./types";

/**
 * Binance lists tokenized US/HK stocks ("bStocks", e.g. NVDABUSDT) as ordinary spot pairs. They are not crypto: no
 * weekend price discovery, no relation to the BTC gate or to crypto breadth. `exchangeInfo` carries no marker for them;
 * the website product list tags them. That endpoint is undocumented, so a dated snapshot is used when it fails.
 */
const PRODUCTS_URL = "https://www.binance.com/bapi/asset/v2/public/asset-service/product/get-products?includeEtf=true";
export const TOKENIZED_SNAPSHOT_DATE = "2026-12-24";
export const TOKENIZED_SNAPSHOT: ReadonlySet<string> = new Set((
  "AAOIB AAPLB ADBEB AGPUB ALABB AMATB AMCB AMDB AMZNB ANTB APPB ARMB ARTYB ASMLB ASTSB AVGOB AXTIB BABAB BBB BEB BMNRB BNCB " +
  "BOTB BRKBB BSPB BYDB CBRSB COHRB COINB COSTB CRCLB CRDOB CRMB CRWDB CRWVB CYPHB DELLB DJTB DRAMB EWJB EWTB EWYB EWZB EWZSB " +
  "FLNCB FRHCB FWDIB GEVB GIGADEVB GLWB GMEB GOOGLB GPROB GSB HIMSB HOODB HPEB IBITB IBMB IGVB INTCB INTWB IRENB IWMB JPMB KORUB " +
  "KSTRB KUAISHOUB LITEB LLYB MDBB MEITUANB MELIB METAB MINIMAXB MRNAB MRVLB MSFTB MSTRB MUB MUUB MVLLB NBISB NFLXB NOKB NUB NVDAB NVDLB " +
  "ORCLB PDDB PENGB PLTRB POPMARTB PYPLB QCOMB QNTB QQQB RDDTB RKLBB SECZB SHAZB SKDDB SKHYB SKUUB SMCIB SMHB SNDKB SNXXB SOXLB SOXSB " +
  "SOXXB SPCXB SPYB SQQQB STXB TENCENTB TMFB TQQQB TSLAB TSMB TTWOB USARB USDEB UVXYB VSTB WDCB WENB XIAOMIB ZHIPUB ZHONGJIB ZMB "
).trim().split(/\s+/).map((base) => `${base}USDT`));

/** A product list with fewer tagged stocks than this is treated as malformed (the snapshot holds 131). */
const MIN_PLAUSIBLE = 20;

export async function loadTokenizedStocks(fetcher: Fetcher = fetch): Promise<{ symbols: ReadonlySet<string>; health: SourceStatus }> {
  try {
    const payload = await fetchJson(PRODUCTS_URL, { source: "Binance product tags", timeoutMs: 4_000, retries: 0, fetcher });
    const rows = payload && typeof payload === "object" ? (payload as Record<string, unknown>).data : null;
    if (!Array.isArray(rows)) throw new Error("product payload was malformed");
    const symbols = new Set<string>();
    for (const row of rows) {
      const { s, tags } = (row ?? {}) as Record<string, unknown>;
      if (typeof s === "string" && Array.isArray(tags) && tags.includes("bStocks")) symbols.add(s);
    }
    if (symbols.size < MIN_PLAUSIBLE) throw new Error(`only ${symbols.size} tokenized stocks tagged`);
    return { symbols, health: { state: "ok", detail: `${symbols.size} tokenized-stock pairs excluded` } };
  } catch (error) {
    return { symbols: TOKENIZED_SNAPSHOT, health: { state: "degraded", detail: `${errorMessage(error)}; using the ${TOKENIZED_SNAPSHOT_DATE} list, newer tokenized stocks may appear` } };
  }
}
