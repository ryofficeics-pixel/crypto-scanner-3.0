// Regenerates tests/e2e/fixtures/*.json from the provider mock (no network).
import { writeFileSync } from "node:fs";
import { runScan } from "@/lib/scan/run-scan";
import { mockMarket } from "../tests/mock-market";

(async () => {
  const now = Date.UTC(2026, 11, 19, 12);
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
    writeFileSync(`tests/e2e/fixtures/scan-${market}.json`, JSON.stringify(body));
  }
})();
