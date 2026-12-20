// Regenerates tests/e2e/fixtures/*.json from the provider mock (no network).
import { writeFileSync } from "node:fs";
import { runScan } from "@/lib/scan/run-scan";
import { mockMarket } from "../tests/mock-market";
import { computeExtremeSignal, computeTrendState, holdingHistory } from "@/lib/strategies/extreme-live";
import { getCarrySignal } from "@/lib/strategies/carry-live";

(async () => {
  const now = Date.UTC(2026, 11, 19, 12);
  let chartAnchor = 100;
  for (const market of ["spot", "futures", "combined"] as const) {
    const holdings = ["ZEREBROUSDT", "EVAAUSDT"];
    const { fetcher } = mockMarket({ symbols: 30, gateOnly: holdings }, now);
    const { body } = await runScan({ market, limit: 20, futuresProvider: "auto" }, { fetcher, now: () => now, holdings });
    // UI fixture only: synthetic candles rarely produce actionable plans, so mark one spot LONG and one perp SHORT
    // to exercise rendering. These are not scanner outputs and must not be used to evaluate signals.
    const scan = body as { results: Array<Record<string, any>> };
    const spot = scan.results.find((result) => result.marketType === "SPOT" && !result.holding);
    if (spot) Object.assign(spot, { direction: "LONG", status: "READY", tier: "A", lifecycle: "TRIGGERED", entryType: "MARKET", entryTriggered: true, setup: { ...spot.setup, direction: "LONG", blockers: [] } });
    const perp = scan.results.find((result) => result.marketType === "USDT_PERPETUAL");
    if (perp) {
      const entry = perp.price;
      Object.assign(perp, { direction: "SHORT", status: "WAITING_ENTRY", tier: "B", lifecycle: "WAITING_ENTRY", entryType: "LIMIT", entry, stopLoss: entry * 1.03, takeProfit1: entry * 0.94, riskRewardT1: 2, setup: { ...perp.setup, direction: "SHORT", blockers: [] } });
    }
    if (market === "spot" && spot) chartAnchor = spot.price;
    writeFileSync(`tests/e2e/fixtures/scan-${market}.json`, JSON.stringify(body));
  }
  // Holdings in both markets (`/api/holdings`): real pipeline, holdings only.
  {
    const holdings = ["ZEREBROUSDT", "EVAAUSDT"];
    const { fetcher } = mockMarket({ symbols: 30, gateOnly: holdings }, now);
    const { body } = await runScan({ market: "combined", limit: 20, futuresProvider: "auto" }, { fetcher, now: () => now, holdings, holdingsOnly: true });
    writeFileSync("tests/e2e/fixtures/holdings.json", JSON.stringify(body));
  }
  // Synthetic rising BTC series for the Extreme panel (UI fixture only).
  const DAY = 86_400_000;
  const start = now - 150 * DAY - (now % DAY);
  const bars = Array.from({ length: 150 }, (_, i) => ({ openTime: start + i * DAY, open: 40_000 + i * 100, high: 40_200 + i * 100, low: 39_900 + i * 100, close: 40_100 + i * 100, quoteVolume: 1e9 }));
  const at = start + 150 * DAY + 3_600_000;
  const signal = computeExtremeSignal(bars, at);
  // Synthetic falling holding (Gate spot) plus one that fails closed.
  const fall = Array.from({ length: 150 }, (_, i) => ({ openTime: start + i * DAY, open: 1 - i * 0.004, high: 1.01 - i * 0.004, low: 0.99 - i * 0.004 - 0.004, close: 1 - (i + 1) * 0.004, quoteVolume: 1e5 }));
  signal.holdings = [
    { symbol: "ZEREBROUSDT", ok: true, venue: "GATE", ...computeTrendState("ZEREBROUSDT", fall, at), history: holdingHistory("ZEREBROUSDT", fall, at, "GATE") },
    { symbol: "EVAAUSDT", ok: false, error: "EVAAUSDT daily data is stale" },
  ];
  writeFileSync("tests/e2e/fixtures/extreme.json", JSON.stringify(signal));
  // Carry monitor fixture: synthetic Gate funding (BTC/ETH high, one symbol unavailable). UI fixture only.
  const settle = (rate: number) => Array.from({ length: 30 }, (_, i) => ({ t: (Math.floor(at / DAY) * DAY - 10 * DAY + (i + 1) * 8 * 3_600_000) / 1000, r: String(rate) }));
  const carryFetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("binance")) return new Response("{}", { status: 451 });
    if (url.includes("INJ_USDT")) return new Response("[]", { status: 200 });
    const rate = url.includes("BTC_USDT") || url.includes("ETH_USDT") ? 0.0004 : 0.00005;
    return new Response(JSON.stringify(settle(rate)), { status: 200 });
  }) as typeof fetch;
  writeFileSync("tests/e2e/fixtures/carry.json", JSON.stringify(await getCarrySignal(carryFetcher, at)));
  // Chart fixture: deterministic synthetic candles for UI tests only.
  const H = 3_600_000;
  // Scaled so the last close equals the spot fixture's LONG card price: plan lines then sit on the chart.
  const raw = Array.from({ length: 120 }, (_, i) => { const o = 100 + Math.sin(i / 6) * 4 + i * 0.05; const c = o + Math.cos(i / 3) * 1.2; return [o, Math.max(o, c) + 0.6, Math.min(o, c) - 0.6, c]; });
  const scale = chartAnchor / raw[raw.length - 1][3];
  const candles = raw.map(([o, h, l, c], i) => [at - (120 - i) * H, o * scale, h * scale, l * scale, c * scale, 1000 + (i % 7) * 150]);
  writeFileSync("tests/e2e/fixtures/candles.json", JSON.stringify({ symbol: "FIXTUREUSDT", market: "spot", exchange: "BINANCE", interval: "1h", candles, gaps: 0, completedOnly: true, fetchedAt: new Date(at).toISOString() }));
})();
