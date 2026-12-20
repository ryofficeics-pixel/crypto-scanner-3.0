import { describe, expect, it } from "vitest";
import { getChartCandles, parseChartRequest } from "@/lib/market/chart-candles";
import { scanHealth } from "@/components/scanner/health";
import { displayDirection, isActionable, pricePrecision, validationText } from "@/components/scanner/format";
import { parseHash } from "@/components/scanner/hooks";
import type { ScanResult } from "@/lib/scoring";
import type { ScanResponse } from "@/components/scanner/types";

describe("chart candles API", () => {
  it("validates every parameter (fail closed)", () => {
    expect(parseChartRequest(new URLSearchParams("symbol=btcusdt&market=spot&interval=1h")).symbol).toBe("BTCUSDT");
    expect(() => parseChartRequest(new URLSearchParams("symbol=BTC&market=spot"))).toThrow(/symbol/);
    expect(() => parseChartRequest(new URLSearchParams("symbol=BTCUSDT&market=margin"))).toThrow(/market/);
    expect(() => parseChartRequest(new URLSearchParams("symbol=BTCUSDT&market=spot&interval=1d"))).toThrow(/interval/);
    expect(() => parseChartRequest(new URLSearchParams("symbol=BTCUSDT&market=spot&exchange=OKX"))).toThrow(/exchange/);
    expect(() => parseChartRequest(new URLSearchParams("symbol=BTCUSDT&market=spot&limit=5000"))).toThrow(/limit/);
  });
  it("returns completed candles only and propagates upstream failure", async () => {
    const now = Date.now();
    const H = 3_600_000;
    const start = Math.floor(now / H) * H - 30 * H;
    const rows = Array.from({ length: 31 }, (_, i) => [start + i * H, "1", "2", "0.5", "1.5", "10", start + (i + 1) * H - 1, "15", 5, "5", "7", "0"]);
    const ok = (async () => new Response(JSON.stringify(rows), { status: 200 })) as typeof fetch;
    const result = await getChartCandles({ symbol: "BTCUSDT", market: "spot", exchange: "BINANCE", interval: "1h", limit: 50 }, ok);
    expect(result.completedOnly).toBe(true);
    expect(result.candles.every(([t]) => t + H <= now)).toBe(true);
    expect(result.candles.length).toBe(30);
    const bad = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    await expect(getChartCandles({ symbol: "BTCUSDT", market: "spot", exchange: "BINANCE", interval: "1h", limit: 50 }, bad)).rejects.toThrow();
  });
});

const scan = (patch: Partial<ScanResponse> = {}): ScanResponse => ({
  scannedAt: new Date().toISOString(), durationMs: 1000, candidateUniverseCount: 10, deepScanCount: 5, successfulScanCount: 5, failedScanCount: 0,
  sourceHealth: { binanceSpot: { state: "ok" }, futures: { state: "ok" } } as ScanResponse["sourceHealth"], announcements: [], results: [], ...patch,
});

describe("scan health", () => {
  it("is never healthy when a required source failed, the scan errored, or data is stale/cached", () => {
    expect(scanHealth("spot", scan(), null, false, false, false, true).level).toBe("ok");
    expect(scanHealth("spot", scan({ sourceHealth: { binanceSpot: { state: "failed" } } as ScanResponse["sourceHealth"] }), null, false, false, false, true).level).toBe("failed");
    expect(scanHealth("futures", scan({ sourceHealth: { binanceSpot: { state: "ok" }, futures: { state: "failed" } } as ScanResponse["sourceHealth"] }), null, false, false, false, true).level).toBe("failed");
    expect(scanHealth("spot", scan(), null, false, true, false, true).level).toBe("degraded");
    expect(scanHealth("spot", scan(), "HTTP 503", false, false, true, true).level).toBe("degraded");
    expect(scanHealth("spot", null, "HTTP 503", false, false, false, true).level).toBe("failed");
    expect(scanHealth("spot", scan({ successfulScanCount: 0 }), null, false, false, false, true).level).toBe("failed");
    expect(scanHealth("spot", scan(), null, false, false, false, false).level).toBe("degraded");
  });
});

describe("display semantics", () => {
  const base = { status: "READY", setup: { direction: "LONG" }, priceValidationStatus: "VALIDATED" } as unknown as ScanResult;
  it("never shows SHORT for spot", () => {
    expect(displayDirection({ ...base, marketType: "SPOT", direction: "SHORT" })).toBe("NEUTRAL");
    expect(isActionable({ ...base, marketType: "SPOT", direction: "SHORT" })).toBe(false);
    expect(displayDirection({ ...base, marketType: "USDT_PERPETUAL", direction: "SHORT" })).toBe("SHORT");
  });
  it("names unvalidated prices plainly", () => {
    expect(validationText("GATE_ONLY")).toMatch(/not cross-validated/);
  });
  it("parses hash routes and rejects unknown views", () => {
    expect(parseHash("#/scanner/asset/BINANCE%3ASPOT%3ABTCUSDT")).toEqual({ view: "scanner", asset: "BINANCE:SPOT:BTCUSDT" });
    expect(parseHash("#/nope")).toEqual({ view: "overview", asset: null });
  });
});

describe("chart price precision", () => {
  it("keeps sub-dollar prices distinguishable on the axis", () => {
    expect(pricePrecision(47077)).toBe(2);
    expect(pricePrecision(1.555)).toBe(3);
    expect(pricePrecision(0.0875)).toBe(4);
    expect(pricePrecision(0.0000123)).toBe(8);
    expect(pricePrecision(NaN)).toBe(2);
  });
});

describe("USDT symbol validation", () => {
  it("accepts single-letter ASCII bases and rejects non-ASCII or bare quote", async () => {
    const { isUsdtSymbol } = await import("@/lib/market/types");
    for (const ok of ["WUSDT", "UUSDT", "BTCUSDT", "1000PEPEUSDT"]) expect(isUsdtSymbol(ok), ok).toBe(true);
    for (const bad of ["USDT", "牛来USDT", "btcusdt", "BTC-USDT", "BTCUSDC", `${"A".repeat(25)}USDT`]) expect(isUsdtSymbol(bad), bad).toBe(false);
    expect(parseChartRequest(new URLSearchParams("symbol=WUSDT&market=spot&interval=1h")).symbol).toBe("WUSDT");
  });
});

describe("chart labels match trade plan rounding", () => {
  it("formats price-line and crosshair labels exactly like formatPrice", async () => {
    const { chartPriceFormat, formatPrice } = await import("@/components/scanner/format");
    // 0.08375 sits on a rounding boundary: chart and plan must agree whatever the float representation.
    for (const [reference, values] of [[0.0875, [0.08375, 0.083749999, 0.0838, 0.0999]], [1.555, [1.5305, 1.59]], [47077, [46999.5, 47077.4]], [0.0000123, [0.00001234567]]] as const) {
      const format = chartPriceFormat(reference);
      for (const value of values) expect(format.formatter(value)).toBe(formatPrice(value));
      const ticks = format.tickmarksFormatter([...values]);
      expect(new Set(ticks.map((tick) => (tick.split(".")[1] ?? "").length)).size).toBe(1);
    }
  });
});
