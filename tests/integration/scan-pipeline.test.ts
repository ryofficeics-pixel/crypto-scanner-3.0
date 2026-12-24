import { describe, expect, it } from "vitest";
import { runScan, parseScanParams, scanBudget, type ScanResponseBody } from "@/lib/scan/run-scan";
import { fetchJson, MarketDataError, newTelemetry, telemetryStore } from "@/lib/market/http";
import { InstanceRateLimiter } from "@/lib/scan/rate-limit";
import { mockMarket } from "../mock-market";

const spot = { market: "spot" as const, limit: 25, futuresProvider: "auto" as const };

describe("scan pipeline with mocked providers", () => {
  it("reports the BTC daily regime and blocks spot longs when it is unavailable (fail closed)", async () => {
    const ok = (await runScan(spot, { fetcher: mockMarket().fetcher })).body as ScanResponseBody;
    expect(ok.sourceHealth.btcDaily?.state).toBe("ok");
    expect(ok.btcRegime).not.toBeNull();
    const failed = (await runScan(spot, { fetcher: mockMarket({ fail: { "interval=1d": 503 } }).fetcher })).body as ScanResponseBody;
    expect(failed.sourceHealth.btcDaily?.state).toBe("failed");
    expect(failed.btcRegime).toBeNull();
    const spotResults = failed.results.filter((r) => r.marketType === "SPOT" && r.setup.type !== "NO_VALID_SETUP");
    for (const r of spotResults) expect(r.setup.blockers.join(" ")).toMatch(/BTC daily regime unavailable/);
    expect(failed.results.some((r) => r.marketType === "SPOT" && r.status === "READY")).toBe(false);
  });

  it("returns a schema-2 spot response with bounded concurrency and request accounting", async () => {
    const { fetcher, stats } = mockMarket({ delayMs: 2 });
    const { status, body } = await runScan(spot, { fetcher });
    const scan = body as ScanResponseBody;
    expect(status).toBe(200);
    expect(scan.schemaVersion).toBe(2);
    expect(scan.results.length).toBeGreaterThan(0);
    expect(scan.results.every((result) => result.marketType === "SPOT" && result.direction !== "SHORT")).toBe(true);
    // stage-1 (5) + stage-2 (8) parallel requests, then 6 workers x 3 klines.
    expect(stats.maxInFlight).toBeLessThanOrEqual(18);
    expect(scan.requestStats.total).toBeLessThanOrEqual(scan.requestStats.budget);
    expect(scan.sourceHealth.binanceFutures.errorCategory).toBe("geo_restricted");
    expect(scan.sourceHealth.futures?.state).toBe("ok");
  });

  it("falls back to Gate perpetuals when Binance USD-M is geo-restricted, keeping identities separate", async () => {
    const { fetcher } = mockMarket();
    const { status, body } = await runScan({ ...spot, market: "combined", limit: 20 }, { fetcher });
    const scan = body as ScanResponseBody;
    expect(status).toBe(200);
    expect(scan.futuresProvider).toBe("Gate USDT perpetual");
    const perps = scan.results.filter((result) => result.marketType === "USDT_PERPETUAL");
    expect(perps.length).toBeGreaterThan(0);
    expect(perps.every((result) => result.instrument?.exchange === "GATE" && result.derivatives !== null)).toBe(true);
    const keys = scan.results.map((result) => `${result.instrument?.exchange}:${result.marketType}:${result.symbol}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("requests nothing it does not use", async () => {
    const urls = async (params: Parameters<typeof runScan>[0], deps: Parameters<typeof runScan>[1] = {}) => {
      const seen: string[] = [];
      const { fetcher } = mockMarket({ gateOnly: ["ZEREBROUSDT"] });
      const { status, body } = await runScan(params, { ...deps, fetcher: (input) => { seen.push(String(input)); return fetcher(input); } });
      expect(status).toBe(200);
      return { seen, scan: body as ScanResponseBody };
    };
    const rolling = (seen: string[]) => seen.filter((url) => url.includes("/api/v3/ticker?")).length;
    const spotScan = await urls(spot, { holdings: ["ZEREBROUSDT"] });
    expect(rolling(spotScan.seen)).toBe(1); // 1h change ranks spot candidates
    expect(new Set(spotScan.seen).size).toBe(spotScan.seen.length); // BTC/ETH context candles are reused
    expect(spotScan.scan.results.some((r) => r.symbol === "BTCUSDT") && spotScan.scan.results.some((r) => r.symbol === "ETHUSDT")).toBe(true);
    // Gate-only holdings need three sequential round trips, so they start before the first candidate.
    const first = (part: string) => spotScan.seen.findIndex((url) => url.includes(part));
    expect(first("/spot/currency_pairs/ZEREBRO_USDT")).toBeLessThan(spotScan.seen.findIndex((url) => /klines\?symbol=C\d+XUSDT/.test(url)));
    expect(rolling((await urls({ ...spot, market: "futures" })).seen)).toBe(0);
    expect(rolling((await urls({ ...spot, market: "combined" }, { holdingsOnly: true, holdings: ["BTCUSDT", "ZEREBROUSDT"] })).seen)).toBe(0);
  });

  it("fails closed with 502 when the required spot overview fails", async () => {
    const { fetcher } = mockMarket({ fail: { "/api/v3/ticker/24hr": 503 } });
    const { status, body } = await runScan(spot, { fetcher });
    expect(status).toBe(502);
    expect((body as { sourceHealth: { binanceSpot: { state: string } } }).sourceHealth.binanceSpot.state).toBe("failed");
  });

  it("fails closed for futures mode when every perpetual provider fails", async () => {
    const { fetcher } = mockMarket({ fail: { "futures/usdt": 503 } });
    const { status } = await runScan({ ...spot, market: "futures" }, { fetcher });
    expect(status).toBe(502);
  });

  it("degrades visibly on partial optional outages without fabricating data", async () => {
    const { fetcher } = mockMarket({ fail: { "spot/tickers": 503, "bapi/composite": 500 } });
    const { status, body } = await runScan(spot, { fetcher });
    const scan = body as ScanResponseBody;
    expect(status).toBe(200);
    expect(scan.sourceHealth.gateSpot.state).toBe("failed");
    expect(scan.results.every((result) => result.gatePrice === null && result.priceValidationStatus !== "VALIDATED")).toBe(true);
    expect(scan.results.every((result) => result.status !== "READY" && result.status !== "WAITING_ENTRY")).toBe(true);
  });

  it("reports malformed kline payloads as per-symbol failures", async () => {
    const { fetcher } = mockMarket({ malformed: "symbol=C5XUSDT" });
    const { body } = await runScan(spot, { fetcher });
    const scan = body as ScanResponseBody;
    expect(scan.failureDetails.some((item) => item.symbol === "C5XUSDT" && item.category === "malformed")).toBe(true);
  });

  it("deep-scans up to 100 per market within the scaled budget; Gate perps capped at 60", async () => {
    const { fetcher } = mockMarket({ symbols: 160 });
    const { body } = await runScan({ ...spot, market: "combined", limit: 100 }, { fetcher, holdings: [] });
    const scan = body as ScanResponseBody;
    const spotCount = scan.results.filter((result) => result.marketType === "SPOT").length + scan.failureDetails.filter((item) => item.marketType === "SPOT").length;
    const perpCount = scan.results.filter((result) => result.marketType === "USDT_PERPETUAL").length + scan.failureDetails.filter((item) => item.marketType === "USDT_PERPETUAL").length;
    expect(scan.futuresProvider).toBe("Gate USDT perpetual");
    expect(spotCount).toBeGreaterThan(60);
    expect(spotCount).toBeLessThanOrEqual(100);
    expect(perpCount).toBeLessThanOrEqual(60);
    expect(scan.requestStats.budget).toBe(scanBudget({ market: "combined", limit: 100 }));
    expect(scan.requestStats.total).toBeLessThanOrEqual(scan.requestStats.budget);
    expect(scan.failureDetails.some((item) => item.category === "budget_exceeded")).toBe(false);
  }, 30_000);

  it("holdings-only mode scans just the pinned coins in both markets with results identical to the full scan", async () => {
    const holdings = ["ZEREBROUSDT", "EVAAUSDT"];
    const now = Date.UTC(2026, 11, 19, 12);
    const full = (await runScan({ ...spot, market: "combined", limit: 20 }, { fetcher: mockMarket({ symbols: 30, gateOnly: holdings }, now).fetcher, now: () => now, holdings })).body as ScanResponseBody;
    const only = (await runScan({ ...spot, market: "combined", limit: 20 }, { fetcher: mockMarket({ symbols: 30, gateOnly: holdings }, now).fetcher, now: () => now, holdings, holdingsOnly: true })).body as ScanResponseBody;
    expect(only.results.every((result) => result.holding)).toBe(true);
    expect(only.results.map((result) => `${result.symbol}:${result.marketType}`).sort()).toEqual(["EVAAUSDT:SPOT", "EVAAUSDT:USDT_PERPETUAL", "ZEREBROUSDT:SPOT", "ZEREBROUSDT:USDT_PERPETUAL"]);
    for (const result of only.results) {
      const twin = full.results.find((item) => item.symbol === result.symbol && item.marketType === result.marketType)!;
      expect(twin, `${result.symbol} ${result.marketType}`).toBeDefined();
      expect(result.setup).toEqual(twin.setup);
      expect([result.entry, result.stopLoss, result.takeProfit1, result.status]).toEqual([twin.entry, twin.stopLoss, twin.takeProfit1, twin.status]);
    }
    expect(only.requestStats.total).toBeLessThan(full.requestStats.total);
  }, 30_000);

  it("tokenized stocks never take a scan slot or count in breadth, but a pinned one is still scanned", async () => {
    const swap = (fetcher: ReturnType<typeof mockMarket>["fetcher"]) => async (input: RequestInfo | URL) => {
      const response = await fetcher(String(input).replaceAll("NVDABUSDT", "C2XUSDT"));
      return new Response((await response.text()).replaceAll("C2XUSDT", "NVDABUSDT").replaceAll("C2X_USDT", "NVDAB_USDT"), { status: response.status });
    };
    const scan = (await runScan(spot, { fetcher: swap(mockMarket().fetcher), holdings: [] })).body as ScanResponseBody;
    expect(scan.results.some((result) => result.symbol === "NVDABUSDT")).toBe(false);
    expect(scan.candidateUniverseCount).toBe(39);
    expect(scan.breadth?.universe.universeCount).toBe(39);
    expect(scan.sourceHealth.tokenizedStocks?.state).toBe("degraded"); // the mock has no product list
    const pinned = (await runScan(spot, { fetcher: swap(mockMarket().fetcher), holdings: ["NVDABUSDT"] })).body as ScanResponseBody;
    expect(pinned.results.find((result) => result.symbol === "NVDABUSDT")?.holding).toBe(true);
  }, 30_000);

  it("stops at the request budget instead of hammering providers", async () => {
    const { fetcher, stats } = mockMarket();
    const { body } = await runScan(spot, { fetcher, budget: 30 });
    expect(stats.requests).toBeLessThanOrEqual(31); // announcements bypass telemetry
    expect((body as ScanResponseBody).failureDetails.some((item) => item.category === "budget_exceeded")).toBe(true);
  });

  it("handles concurrent scans with isolated telemetry (provider-mocked load test)", async () => {
    const { fetcher, stats } = mockMarket({ delayMs: 1 });
    const started = Date.now();
    const scans = await Promise.all(Array.from({ length: 10 }, () => runScan(spot, { fetcher })));
    const elapsed = Date.now() - started;
    const totals = scans.map((scan) => (scan.body as ScanResponseBody).requestStats.total);
    expect(new Set(totals).size).toBe(1);
    expect(stats.requests).toBe(totals[0] * 10 + 10);
    expect(elapsed).toBeLessThan(30_000);
  });
});

describe("request parameters and rate limit", () => {
  it("validates and caps query parameters", () => {
    expect(parseScanParams(new URL("http://x/api/scan?market=futures&limit=500"))).toMatchObject({ ok: true, params: { market: "futures", limit: 100 } });
    expect(parseScanParams(new URL("http://x/api/scan?market=margin")).ok).toBe(false);
    expect(parseScanParams(new URL("http://x/api/scan?limit=abc")).ok).toBe(false);
    expect(parseScanParams(new URL("http://x/api/scan?futuresProvider=evil")).ok).toBe(false);
    expect(parseScanParams(new URL("http://x/api/scan"))).toMatchObject({ ok: true, params: { market: "spot", limit: 60 } });
    expect(parseScanParams(new URL("http://x/api/scan?market=combined"))).toMatchObject({ ok: true, params: { market: "combined", limit: 40 } });
    expect(parseScanParams(new URL("http://x/api/scan?limit=5"))).toMatchObject({ ok: true, params: { limit: 20 } });
  });
  it("limits requests per key per window", () => {
    const limiter = new InstanceRateLimiter(2, 1_000);
    expect(limiter.check("a", 0).allowed).toBe(true);
    expect(limiter.check("a", 1).allowed).toBe(true);
    expect(limiter.check("a", 2)).toMatchObject({ allowed: false, retryAfterSeconds: 1 });
    expect(limiter.check("a", 1_001).allowed).toBe(true);
  });
});

describe("http client", () => {
  it("never retries geo restriction or IP bans", async () => {
    for (const code of [451, 418]) {
      let calls = 0;
      const fetcher = async () => { calls++; return new Response("{}", { status: code }); };
      await expect(fetchJson("https://x", { source: "T", retries: 3, fetcher })).rejects.toBeInstanceOf(MarketDataError);
      expect(calls).toBe(1);
    }
  });
  it("honours a short Retry-After on 429 and gives up on long ones", async () => {
    let calls = 0;
    const fetcher = async () => { calls++; return calls === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "0" } }) : Response.json({ ok: true }); };
    expect(await fetchJson("https://x", { source: "T", retries: 1, fetcher })).toEqual({ ok: true });
    let longCalls = 0;
    const slow = async () => { longCalls++; return new Response("{}", { status: 429, headers: { "retry-after": "60" } }); };
    await expect(fetchJson("https://x", { source: "T", retries: 2, fetcher: slow })).rejects.toMatchObject({ category: "rate_limited" });
    expect(longCalls).toBe(1);
  });
  it("categorizes timeouts", async () => {
    const hang = (_: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    await expect(fetchJson("https://x", { source: "T", retries: 0, timeoutMs: 10, fetcher: hang })).rejects.toMatchObject({ category: "timeout" });
  });
  it("counts requests inside a telemetry scope", async () => {
    const telemetry = newTelemetry(1);
    await telemetryStore.run(telemetry, async () => {
      await fetchJson("https://x", { source: "T", fetcher: async () => Response.json([]) });
      await expect(fetchJson("https://x", { source: "T", fetcher: async () => Response.json([]) })).rejects.toMatchObject({ category: "budget_exceeded" });
    });
    expect(telemetry.requests).toBe(1);
  });
});
