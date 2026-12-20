import { describe, expect, it } from "vitest";
import { runScan, type ScanResponseBody } from "@/lib/scan/run-scan";
import { gateUsdtProvider } from "@/lib/market/futures";
import type { FuturesProvider } from "@/lib/market/futures/types";
import { DEFAULT_HOLDINGS, HOLDING_REASON, parseHoldings } from "@/lib/scan/holdings";
import { mockMarket } from "../mock-market";

const HOLDINGS = ["ZEREBROUSDT", "EVAAUSDT"];

describe("pinned holdings", () => {
  it("defaults to ZEREBRO and EVAA and validates env overrides", () => {
    expect([...DEFAULT_HOLDINGS]).toEqual(HOLDINGS);
    expect(parseHoldings(undefined)).toEqual(HOLDINGS);
    expect(parseHoldings("zerebro, EVAAUSDT,evaa,bad-sym,")).toEqual(HOLDINGS);
    expect(parseHoldings("")).toEqual([]);
  });

  it("scans Gate-only holdings on Gate spot (LONG only, GATE_ONLY price status, Gate fee)", async () => {
    const { fetcher } = mockMarket({ gateOnly: HOLDINGS });
    const { status, body } = await runScan({ market: "spot", limit: 20, futuresProvider: "auto" }, { fetcher, holdings: HOLDINGS });
    const scan = body as ScanResponseBody;
    expect(status).toBe(200);
    const held = scan.results.filter((result) => result.holding);
    const failed = scan.failureDetails.filter((item) => HOLDINGS.includes(item.symbol));
    expect(held.length + failed.length).toBe(2);
    expect(held.length).toBeGreaterThan(0);
    for (const result of held) {
      expect(result.instrument?.exchange).toBe("GATE");
      expect(result.marketType).toBe("SPOT");
      expect(result.direction).not.toBe("SHORT");
      expect(result.priceValidationStatus).toBe("GATE_ONLY");
      expect(result.priceValidated).toBe(false);
      expect(result.candidateReasons[0]).toBe(HOLDING_REASON);
      expect(result.costs?.feeRatePerSide).toBeCloseTo(0.002);
    }
  });

  it("scans perp holdings on the selected provider when listed there", async () => {
    const { fetcher } = mockMarket({ gateOnly: HOLDINGS });
    const { body } = await runScan({ market: "futures", limit: 20, futuresProvider: "auto" }, { fetcher, holdings: HOLDINGS });
    const scan = body as ScanResponseBody;
    expect(scan.futuresProvider).toBe("Gate USDT perpetual");
    const held = scan.results.filter((result) => result.holding);
    expect(held.length + scan.failureDetails.filter((item) => HOLDINGS.includes(item.symbol)).length).toBe(2);
    expect(held.every((result) => result.marketType === "USDT_PERPETUAL" && result.instrument?.exchange === "GATE")).toBe(true);
  });

  it("loads missing perp holdings from Gate when the selected provider does not list them, labelled", async () => {
    const { fetcher } = mockMarket({ gateOnly: HOLDINGS });
    const fakeBinance: FuturesProvider = {
      ...gateUsdtProvider,
      exchange: "BINANCE",
      label: "Fake USD-M",
      async loadUniverse(f) {
        const universe = await gateUsdtProvider.loadUniverse(f);
        return { ...universe, exchange: "BINANCE", tickers: universe.tickers.filter((ticker) => !HOLDINGS.includes(ticker.instrument.symbol)) };
      },
    };
    const { body } = await runScan({ market: "futures", limit: 20, futuresProvider: "auto" }, { fetcher, holdings: HOLDINGS, providers: { binance: fakeBinance, gate: gateUsdtProvider } });
    const scan = body as ScanResponseBody;
    expect(scan.futuresProvider).toBe("Fake USD-M");
    const held = scan.results.filter((result) => result.holding);
    expect(held.length).toBeGreaterThan(0);
    for (const result of held) expect(result.candidateReasons.some((reason) => reason.includes("not listed on Fake USD-M"))).toBe(true);
  });

  it("reports unlisted holdings as failures instead of fabricating data", async () => {
    const { fetcher } = mockMarket();
    const { body } = await runScan({ market: "futures", limit: 20, futuresProvider: "gate" }, { fetcher, holdings: ["NOPEUSDT"] });
    const scan = body as ScanResponseBody;
    expect(scan.results.some((result) => result.symbol === "NOPEUSDT")).toBe(false);
    expect(scan.failureDetails.find((item) => item.symbol === "NOPEUSDT")?.message).toMatch(/not listed/);
  });
});
