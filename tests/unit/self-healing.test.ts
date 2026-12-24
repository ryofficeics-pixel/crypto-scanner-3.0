import { describe, expect, it } from "vitest";
import { getNewListingAnnouncementsWithHealth } from "@/lib/announcements";
import { binanceUsdmProvider, buildBinanceUniverse } from "@/lib/market/futures/binance-usdm";
import { getMarketOverview, STABLE_BASES } from "@/lib/market/binance";
import { parseGateContract } from "@/lib/market/futures/gate-usdt";
import { excludedBase } from "@/lib/market/futures/types";
import { loadTokenizedStocks } from "@/lib/market/tokenized";
import { toFundingSignal } from "@/lib/scan/run-scan";
import { dailyFunding, evaluateCarry, getCarrySignal } from "@/lib/strategies/carry-live";
import { buildDerivativesContext } from "@/lib/signals/derivatives";
import { parseHash } from "@/components/scanner/hooks";
import { isScanResponse } from "@/components/scanner/payload";
import { mirrorPatternText, scanSymbol } from "@/lib/scoring";
import { makeCandles } from "../helpers";
import spot from "../e2e/fixtures/scan-spot.json";
import futures from "../e2e/fixtures/scan-futures.json";
import combined from "../e2e/fixtures/scan-combined.json";
import holdings from "../e2e/fixtures/holdings.json";
import { binanceExchangeInfo, binancePremium, binanceTickers, gateContracts } from "../fixtures/futures-payloads";

const H = 3_600_000;
const DAY = 24 * H;
const EIGHT = Date.UTC(2026, 11, 24, 16);

describe("Binance funding interval", () => {
  const build = (info: unknown, next = EIGHT) => buildBinanceUniverse(binanceExchangeInfo, binanceTickers, [{ ...binancePremium[0], nextFundingTime: next }], info).tickers[0];
  it("uses the published interval; unlisted symbols keep Binance's documented 8h default", () => {
    expect(build([{ symbol: "BTCUSDT", fundingIntervalHours: 4 }], EIGHT - 4 * H).fundingIntervalHours).toBe(4);
    expect(build([{ symbol: "OTHERUSDT", fundingIntervalHours: 1 }]).fundingIntervalHours).toBe(8);
  });
  it("fails closed when the interval is unavailable, malformed or contradicted by the next settlement", () => {
    expect(build(null).fundingIntervalHours).toBeNull();
    expect(build([{ symbol: "BTCUSDT", fundingIntervalHours: 0 }]).fundingIntervalHours).toBeNull();
    expect(build([], EIGHT - 4 * H).fundingIntervalHours).toBeNull();
    expect(build([], EIGHT + 5).fundingIntervalHours).toBe(8); // millisecond jitter is not a contradiction
    expect(toFundingSignal("BTCUSDT", 0.001, null)).toBeUndefined();
    expect(buildDerivativesContext(build(null), null, null, null).missing).toContain("funding interval");
  });
  it("a funding-info outage degrades the provider visibly but keeps it usable", async () => {
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("exchangeInfo")) return Response.json(binanceExchangeInfo);
      if (url.includes("ticker/24hr")) return Response.json(binanceTickers);
      if (url.includes("premiumIndex")) return Response.json(binancePremium);
      return new Response("{}", { status: 500 });
    }) as typeof fetch;
    const universe = await binanceUsdmProvider.loadUniverse(fetcher);
    expect(universe.health.state).toBe("degraded");
    expect(universe.health.detail).toContain("funding interval");
    expect(universe.tickers).toHaveLength(1);
  });
  it("excludes non-ASCII symbols like every other market", () => {
    const row = { ...binanceExchangeInfo.symbols[0], symbol: "龙虾USDT", baseAsset: "龙虾" };
    const universe = buildBinanceUniverse({ symbols: [row] }, [{ ...binanceTickers[0], symbol: "龙虾USDT" }], [], []);
    expect(universe.tickers).toHaveLength(0);
    expect(universe.excluded[0].reason).toContain("symbol");
  });
});

describe("carry funding history", () => {
  const now = Date.UTC(2026, 11, 20, 5);
  const today = Date.UTC(2026, 11, 20);
  /** `days` full days of 8h settlements ending at today's 00:00. */
  const settle = (days: number, rate: (day: number) => number, jitter = 0) => Array.from({ length: days * 3 }, (_, i) => ({ time: today - days * DAY + (i + 1) * 8 * H + jitter, rate: rate(Math.floor(i / 3)) }));
  it("keeps a 00:00 settlement in its own day despite exchange timestamp drift", () => {
    const rate = (day: number) => (day + 1) / 10_000;
    expect(dailyFunding(settle(5, rate, 5), now)).toEqual(dailyFunding(settle(5, rate), now));
    expect(dailyFunding(settle(5, rate, 1_000), now)).toEqual(dailyFunding(settle(5, rate), now));
  });
  it("remembers an entry older than 30 days (hysteresis needs the history)", async () => {
    const history = settle(60, (day) => (day === 5 ? 0.0004 : 0.0001));
    const fetcher = (async (input: RequestInfo | URL) => {
      const limit = Number(new URL(String(input)).searchParams.get("limit"));
      return Response.json(history.slice(-limit).map((s) => ({ fundingTime: s.time, fundingRate: String(s.rate) })));
    }) as typeof fetch;
    const signal = await getCarrySignal(fetcher, now);
    expect(signal.rows[0]).toMatchObject({ ok: true, on: true, stateKnown: true });
  });
  it("ignores everything before a missing day and fails on a recent gap", () => {
    const days = dailyFunding(settle(20, (day) => (day === 2 ? 0.0004 : 0.0001)), now);
    expect(evaluateCarry("XUSDT", days, now, "GATE")).toMatchObject({ on: true });
    expect(evaluateCarry("XUSDT", days.filter((_, i) => i !== 8), now, "GATE")).toMatchObject({ on: false, stateKnown: false });
    expect(() => evaluateCarry("XUSDT", days.filter((_, i) => i !== 18), now, "GATE")).toThrow(/gap/);
  });
  it("marks the state unknown when the history holds neither an entry nor an exit", () => {
    const quiet = evaluateCarry("XUSDT", dailyFunding(settle(20, () => 0.0001), now), now, "GATE");
    expect(quiet).toMatchObject({ on: false, stateKnown: false });
    const exited = evaluateCarry("XUSDT", dailyFunding(settle(20, (day) => (day === 9 ? -0.0001 : 0.0001)), now), now, "GATE");
    expect(exited).toMatchObject({ on: false, stateKnown: true });
  });
});

describe("listing announcements", () => {
  it("requests a page size the endpoint accepts (30 returns HTTP 400)", async () => {
    let size = 0;
    await getNewListingAnnouncementsWithHealth(async (input) => { size = Number(new URL(String(input)).searchParams.get("pageSize")); return Response.json({ data: { catalogs: [{ articles: [] }] } }); });
    expect([10, 20, 50]).toContain(size);
  });
});

describe("client input that must never crash the app", () => {
  it("survives a malformed asset link", () => {
    expect(parseHash("#/scanner/asset/%E0%A4%A")).toEqual({ view: "scanner", asset: null });
  });
  it("accepts every real scan payload and rejects anything the views cannot render", () => {
    for (const scan of [spot, futures, combined, holdings]) expect(isScanResponse(scan)).toBe(true);
    for (const bad of [null, {}, [], "x", { ...spot, scannedAt: "x" }, { ...spot, results: [{}] }, { ...spot, sourceHealth: undefined }, { ...spot, schemaVersion: 1 }, { ...spot, announcements: undefined }]) expect(isScanResponse(bad)).toBe(false);
  });
});

describe("spot and perp universes hold live crypto only", () => {
  const now = Date.UTC(2026, 11, 24, 9);
  const row = (symbol: string, closeTime = now - 60_000) => ({ symbol, lastPrice: "10", quoteVolume: "5000000", priceChangePercent: "1", closeTime });
  const overview = async (rows: unknown[]) => (await getMarketOverview((async () => Response.json(rows)) as typeof fetch, { rolling1h: false, now })).tickers.map((ticker) => ticker.symbol);
  it("drops pairs whose 24h window ended long ago (delisted or halted)", async () => {
    expect(await overview([row("BTCUSDT"), row("THINUSDT", now - 40 * 60_000), row("FTMUSDT", now - 9 * DAY)])).toEqual(["BTCUSDT", "THINUSDT"]);
  });
  it("keeps JUP, SYRUP and UP; still drops leveraged tokens and stablecoins", async () => {
    expect(await overview(["BTCUSDT", "JUPUSDT", "SYRUPUSDT", "UPUSDT", "BTCUPUSDT", "ETHBEARUSDT", "UUSDT", "RWUSDUSDT", "USDCUSDT"].map((symbol) => row(symbol)))).toEqual(["BTCUSDT", "JUPUSDT", "SYRUPUSDT", "UPUSDT"]);
    expect(excludedBase("SYRUP", STABLE_BASES)).toBeNull();
    expect(excludedBase("BTCDOWN", STABLE_BASES)).toBe("leveraged token");
  });
  it("drops non-ASCII pairs before selection, without reporting them as malformed", async () => {
    const result = await getMarketOverview((async () => Response.json([row("BTCUSDT"), row("币安人生USDT")])) as typeof fetch, { rolling1h: false, now });
    expect(result.tickers.map((ticker) => ticker.symbol)).toEqual(["BTCUSDT"]);
    expect(result.health.state).toBe("ok");
  });
  it("drops Gate stock, index, metal and forex contracts", () => {
    const contract = (name: string, contract_type?: string) => ({ ...gateContracts[0], name, contract_type });
    expect(parseGateContract(contract("SPX_USDT", "")).instrument).not.toBeNull();
    expect(parseGateContract(contract("BTC_USDT")).instrument).not.toBeNull();
    expect(parseGateContract(contract("NVDA_USDT", "stocks"))).toMatchObject({ instrument: null, reason: "non-crypto contract (stocks)" });
  });
  it("reads tokenized stocks from product tags and falls back to the dated list, visibly", async () => {
    const products = Array.from({ length: 30 }, (_, i) => ({ s: `S${i}BUSDT`, tags: ["bStocks"] }));
    const live = await loadTokenizedStocks(async () => Response.json({ data: [...products, { s: "BTCUSDT", tags: ["pos"] }] }));
    expect(live.symbols.size).toBe(30);
    expect(live.health.state).toBe("ok");
    for (const reply of [() => new Response("{}", { status: 403 }), () => Response.json({ data: [] })]) {
      const fallback = await loadTokenizedStocks(async () => reply());
      expect(fallback.symbols.has("NVDABUSDT")).toBe(true);
      expect(fallback.symbols.has("BNBUSDT")).toBe(false);
      expect(fallback.health.state).toBe("degraded");
    }
  });
});

describe("short-side pattern text", () => {
  it("names the real pattern, not its mirror image", () => {
    const pairs = [["Double bottom forming", "Double top forming"], ["Inverse H&S confirmed", "H&S confirmed"], ["descending wedge failed", "ascending wedge failed"]];
    for (const [a, b] of pairs) { expect(mirrorPatternText(a)).toBe(b); expect(mirrorPatternText(b)).toBe(a); }
    for (const same of ["triangle compression forming", "No confirmed chart pattern"]) expect(mirrorPatternText(same)).toBe(same);
  });
  it("type and text agree on every short result", () => {
    const NAME: Record<string, RegExp> = { double_top: /^double top/i, double_bottom: /^double bottom/i, head_and_shoulders: /^H&S/, inverse_head_and_shoulders: /^Inverse H&S/, ascending_wedge: /^ascending/, descending_wedge: /^descending/ };
    let checked = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const candles = makeCandles(250, 50 + seed, 0.0004, 0.012 + (seed % 5) * 0.01);
      const result = scanSymbol("TESTUSDT", { m15: candles, h1: candles, h4: candles }, { priceChangePercent: 0, quoteVolume: 1e7, candidateReasons: [], livePrice: candles.at(-1)!.close }, { side: "SHORT", marketType: "USDT_PERPETUAL" });
      if (!result || !NAME[result.pattern.type]) continue;
      expect(result.pattern.description).toMatch(NAME[result.pattern.type]);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
