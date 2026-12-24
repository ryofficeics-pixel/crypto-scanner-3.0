import { expect, test, type Page } from "@playwright/test";
import spot from "./fixtures/scan-spot.json";
import futures from "./fixtures/scan-futures.json";
import combined from "./fixtures/scan-combined.json";
import extreme from "./fixtures/extreme.json";
import carry from "./fixtures/carry.json";
import candles from "./fixtures/candles.json";
import holdingsScan from "./fixtures/holdings.json";

const fixtures: Record<string, unknown> = { spot, futures, combined };
const VIEWPORTS: Array<[number, number]> = [[320, 700], [360, 800], [375, 812], [390, 844], [412, 915], [430, 932], [768, 1024], [1024, 768], [1440, 900]];

async function mockScan(page: Page, override?: { status: number; body: unknown }) {
  await page.route("**/api/extreme**", (route) => route.fulfill({ json: extreme }));
  await page.route("**/api/carry**", (route) => route.fulfill({ json: carry }));
  await page.route("**/api/candles**", (route) => route.fulfill({ json: candles }));
  await page.route("**/api/holdings**", (route) => route.fulfill({ json: { ...holdingsScan, scannedAt: new Date().toISOString() } }));
  await page.route("**/api/scan**", async (route) => {
    if (override) return route.fulfill({ status: override.status, json: override.body });
    const market = new URL(route.request().url()).searchParams.get("market") ?? "spot";
    return route.fulfill({ json: { ...(fixtures[market] as object), scannedAt: new Date().toISOString() } });
  });
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => { if (response.status() >= 400 && !response.url().includes("/api/")) errors.push(`${response.status()} ${response.url()}`); });
  return errors;
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 0) < 1024;
async function goTo(page: Page, label: string) {
  if (isMobile(page)) {
    const primary = ["Overview", "Opportunities", "Scanner", "Holdings"];
    if (!primary.includes(label)) {
      await page.locator(".bottom-nav").getByRole("button", { name: "More" }).click();
      await page.getByRole("navigation", { name: "More sections" }).getByRole("button", { name: new RegExp(`^${label}`) }).click();
    } else {
      await page.locator(".bottom-nav").getByRole("button", { name: label }).click();
    }
  } else {
    await page.locator(".sidebar").getByRole("button", { name: label, exact: true }).click();
  }
}
const market = (page: Page, name: "Spot" | "Futures" | "Combined") => page.getByRole("group", { name: "Market" }).getByRole("button", { name }).click();

test("overview loads with scan status, BTC context and a labelled opportunity card", async ({ page }) => {
  const errors = collectErrors(page);
  await mockScan(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Scan status" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "BTC context" })).toBeVisible();
  const card = page.locator(".card").first();
  await expect(card).toBeVisible();
  await expect(card).toContainText("SPOT · Binance");
  await expect(page.getByText(/not a probability/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("market selector switches spot, futures and combined, labels each result and persists", async ({ page }) => {
  await mockScan(page);
  await page.goto("/#/scanner");
  await expect(page.locator(".scan-rows .row").first()).toBeVisible();
  await expect(page.locator(".scan-rows").getByText("PERP", { exact: true })).toHaveCount(0);
  await market(page, "Futures");
  await expect(page.locator(".scan-rows").getByText("PERP", { exact: true }).first()).toBeVisible();
  await expect(page.locator(".scan-rows").getByText("SPOT", { exact: true })).toHaveCount(0);
  await market(page, "Combined");
  await expect(page.locator(".scan-rows").getByText("PERP", { exact: true }).first()).toBeVisible();
  await expect(page.locator(".scan-rows").getByText("SPOT", { exact: true }).first()).toBeVisible();
  await expect(page.locator(".scan-rows").getByText("▼ SHORT").first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole("group", { name: "Market" }).getByRole("button", { name: "Combined" })).toHaveAttribute("aria-pressed", "true");
});

test("scanner search, filters, sorting and reset", async ({ page }) => {
  await mockScan(page);
  await page.goto("/#/scanner");
  await market(page, "Combined");
  const rows = page.locator(".scan-rows .row");
  await expect(rows.first()).toBeVisible();
  const total = await rows.count();
  await page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Short" }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "All" }).click();
  await page.getByPlaceholder(/Search symbol/).fill("zerebro");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("ZEREBRO");
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(rows).toHaveCount(total);
  await page.getByText(/Status, setup, evidence and sort/).click();
  await page.getByLabel("Sort by").selectOption("volume");
  const byVolume = (await rows.allTextContents()).join("|");
  await page.getByLabel("Sort by").selectOption("change");
  await expect.poll(async () => (await rows.allTextContents()).join("|")).not.toBe(byVolume);
  await page.getByLabel("Status").selectOption("INVALID");
  await expect(page.getByText("No results match these filters")).toBeVisible();
});

test("opportunity card expands evidence; missing evidence is never shown as a value", async ({ page }) => {
  await mockScan(page);
  await page.goto("/#/opportunities");
  const toggle = page.getByRole("button", { name: "Evidence" }).first();
  await toggle.click();
  await expect(page.getByRole("button", { name: "Less" }).first()).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".evidence-list").first()).toBeVisible();
  const missing = page.locator(".evidence-missing");
  for (const item of await missing.all()) await expect(item).toHaveText("Missing");
});

test("spot mode never offers or shows SHORT", async ({ page }) => {
  await mockScan(page);
  await page.goto("/#/scanner");
  await expect(page.locator(".scan-rows .row").first()).toBeVisible();
  await expect(page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Short" })).toHaveCount(0);
  await expect(page.getByText("▼ SHORT")).toHaveCount(0);
  await goTo(page, "Opportunities");
  await expect(page.getByText("▼ SHORT")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Spot · long only/ })).toBeVisible();
});

test("required-source failure is shown with retry, never as healthy", async ({ page }) => {
  await mockScan(page, { status: 502, body: { error: "Binance 24h tickers returned HTTP 503" } });
  await page.goto("/");
  await expect(page.getByRole("alert").filter({ hasText: "HTTP 503" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.locator(".status-line")).not.toContainText("Healthy");
});

test("optional-source degradation is visible on overview and diagnostics", async ({ page }) => {
  const degraded = { ...(spot as Record<string, any>), sourceHealth: { ...(spot as Record<string, any>).sourceHealth, gateSpot: { state: "failed", detail: "Gate spot tickers returned HTTP 503" } } };
  await mockScan(page, { status: 200, body: degraded });
  await page.goto("/");
  await expect(page.locator(".status-line")).toContainText("Degraded");
  await goTo(page, "Diagnostics");
  const row = page.locator(".row").filter({ hasText: "Gate spot" });
  await expect(row).toContainText("Failed");
  await expect(row).toContainText("HTTP 503");
});

test("stale and partial scans are flagged", async ({ page }) => {
  const old = { ...(spot as Record<string, any>), scannedAt: new Date(Date.now() - 60 * 60_000).toISOString(), failures: ["FOOUSDT: HTTP 500"], failedScanCount: 1 };
  await page.route("**/api/extreme**", (route) => route.fulfill({ json: extreme }));
  await page.route("**/api/scan**", (route) => route.fulfill({ json: old }));
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: "Stale data" })).toBeVisible();
  await expect(page.locator(".status-line")).toContainText("Degraded");
  await goTo(page, "Diagnostics");
  await expect(page.getByText("FOOUSDT: HTTP 500")).toBeVisible();
});

test("asset detail opens from the scanner with chart and plan, and back closes it", async ({ page }) => {
  await mockScan(page);
  await page.goto("/#/scanner");
  await page.locator(".scan-rows .row").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Trade plan")).toBeVisible();
  await expect(dialog.locator(".chart-box canvas").first()).toBeVisible();
  await expect(dialog).toContainText("120 completed candles");
  const before = await dialog.locator(".chart-box").boundingBox();
  await page.setViewportSize({ width: 412, height: 915 });
  await expect.poll(async () => (await dialog.locator(".chart-box").boundingBox())?.width ?? 999).toBeLessThanOrEqual(412);
  await expect.poll(async () => {
    const box = await dialog.locator(".chart-box").boundingBox();
    const widest = await dialog.locator(".chart-box canvas").evaluateAll((items) => Math.max(...items.map((item) => item.getBoundingClientRect().right)));
    return widest - (box ? box.x + box.width : 0);
  }).toBeLessThanOrEqual(1);
  expect(before?.width ?? 0).toBeGreaterThan(200);
  await dialog.getByText("Market structure", { exact: true }).click();
  await expect(dialog).toContainText("Latest break");
  await expect(dialog).toContainText("Confirmed pivots");
  await dialog.getByRole("button", { name: "Close asset detail" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".scan-rows")).toBeVisible();
});

test("chart failure is shown without synthetic candles", async ({ page }) => {
  await mockScan(page);
  await page.route("**/api/candles**", (route) => route.fulfill({ status: 502, json: { error: "Binance klines HTTP 503" } }));
  await page.goto("/#/scanner");
  await page.locator(".scan-rows .row").first().click();
  await expect(page.getByRole("dialog")).toContainText("Chart unavailable: Binance klines HTTP 503");
  await expect(page.getByRole("dialog").locator(".chart-box canvas")).toHaveCount(0);
});

test("holdings: pinned assets are badged, validated and the Extreme rule is labelled unvalidated", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await expect(page).toHaveTitle("Crypto Scanner 5.0");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("5.0");
  await goTo(page, "Holdings");
  const cards = page.locator("#main .card").filter({ hasText: "PINNED" });
  await expect(cards.first()).toBeVisible();
  await expect(page.getByText("SPOT · Gate").first()).toBeVisible();
  await expect(page.getByText("Price not cross-validated (Gate only)").first()).toBeVisible();
  const trend = page.getByRole("region", { name: /Daily trend/ });
  await expect(trend).toContainText("Unvalidated");
  await expect(trend).toContainText("ZEREBRO");
  await expect(trend).toContainText("Cash");
  await expect(trend).toContainText("EVAAUSDT daily data is stale");
  const structure = page.getByRole("list", { name: "Holdings market structure" });
  await expect(structure).toContainText("ZEREBRO");
  await expect(structure).toContainText("EVAA");
  await expect(structure).toContainText("4h trend (confirmed pivots)");
});

test("holdings show spot and perp for every pinned coin regardless of the market selector", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await market(page, "Spot");
  await goTo(page, "Holdings");
  const all = page.getByRole("region", { name: /All markets/ });
  for (const symbol of ["ZEREBRO", "EVAA"]) {
    await expect(all.locator(".card").filter({ hasText: symbol }).filter({ hasText: "SPOT ·" }).first()).toBeVisible();
    await expect(all.locator(".card").filter({ hasText: symbol }).filter({ hasText: "PERP ·" }).first()).toBeVisible();
  }
  await all.getByRole("button", { name: "Details" }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog")).not.toContainText("not in the current scan");
});

test("holdings scan failure fails closed with retry", async ({ page }) => {
  await mockScan(page);
  let calls = 0;
  await page.unroute("**/api/holdings**");
  await page.route("**/api/holdings**", (route) => { calls++; return calls === 1 ? route.fulfill({ status: 502, json: { error: "Binance spot overview HTTP 503" } }) : route.fulfill({ json: { ...holdingsScan, scannedAt: new Date().toISOString() } }); });
  await page.goto("/#/holdings");
  const all = page.getByRole("region", { name: /All markets/ });
  await expect(all.getByRole("alert")).toContainText("Holdings scan failed: Binance spot overview HTTP 503");
  await expect(all.locator(".card")).toHaveCount(0);
  await all.getByRole("button", { name: "Retry" }).click();
  await expect(all.locator(".card").filter({ hasText: "ZEREBRO" }).first()).toBeVisible();
});

test("asset detail shows the engine's 4h structure: break, liquidity sweeps/reclaims and pivots", async ({ page }) => {
  const base = spot as { results: Array<Record<string, unknown>> };
  const first = base.results[0] as { symbol: string; price: number };
  const t = Date.UTC(2026, 11, 18, 4);
  const structure = {
    timeframe: "4h", deviationPct: 2.5, breakMode: "close", analysisSide: "LONG", trend: "up",
    event: "CHOCH_BULLISH", eventLevel: first.price * 0.98, eventTime: t + 8 * 3_600_000,
    pivots: [
      { type: "low", price: first.price * 0.9, time: t - 16 * 3_600_000, confirmedTime: t - 8 * 3_600_000 },
      { type: "high", price: first.price * 0.98, time: t - 8 * 3_600_000, confirmedTime: t },
    ],
    liquidity: [
      { side: "sell_side", level: first.price * 0.9, touches: 2, swept: true, sweptTime: t, reclaimed: true, reclaimedTime: t + 4 * 3_600_000 },
      { side: "buy_side", level: first.price * 1.05, touches: 3, swept: false, sweptTime: null, reclaimed: false, reclaimedTime: null },
    ],
  };
  await mockScan(page);
  await page.unroute("**/api/scan**");
  await page.route("**/api/scan**", (route) => route.fulfill({ json: { ...base, scannedAt: new Date().toISOString(), results: [{ ...first, structure }, ...base.results.slice(1)] } }));
  await page.goto("/#/scanner");
  await page.locator(".scan-rows .row").filter({ hasText: first.symbol.replace(/USDT$/, "") }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Market structure", { exact: true }).click();
  await expect(dialog).toContainText("Change of character ▲");
  const pools = dialog.getByRole("list", { name: "Liquidity pools" });
  await expect(pools).toContainText("Swept + reclaimed");
  await expect(pools).toContainText("Untouched");
  await expect(pools).toContainText("Buy-side · from swing highs");
  await expect(dialog.getByRole("list", { name: "Confirmed pivots" }).locator("li")).toHaveCount(2);
});

test("research shows Extreme, carry and backtests with honest labels", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await goTo(page, "Research");
  const ex = page.getByRole("region", { name: /Extreme/ });
  await expect(ex.locator(".extreme-label")).toHaveText("EXTREME");
  await expect(ex).toContainText("Hold BTC");
  await ex.getByText(/Why this strategy/).click();
  await expect(ex.getByRole("table")).toContainText("Search winner (rejected)");
  await expect(ex.getByRole("table")).toContainText("Holdout (unseen)");
  const carryRegion = page.getByRole("region", { name: /Funding carry/ });
  await expect(carryRegion).toContainText("Entry rule met: BTC, ETH");
  await expect(carryRegion).toContainText("Funding unavailable for: INJ");
  const bt = page.getByRole("region", { name: /Scanner backtest/ });
  await expect(bt).toContainText("No evidence of positive net edge");
  await expect(bt).toContainText("Holdout (out-of-sample)");
  await expect(bt).toContainText("Fill rate");
  await expect(page.getByRole("region", { name: /Failed experiments/ })).toContainText("Binance-listing front-run");
});

test("Extreme fails closed when its data is unavailable", async ({ page }) => {
  await mockScan(page);
  await page.route("**/api/extreme**", (route) => route.fulfill({ status: 502, json: { error: "BTC daily data is stale" } }));
  await page.goto("/");
  await expect(page.getByText("BTC daily trend unavailable: BTC daily data is stale")).toBeVisible();
  await goTo(page, "Research");
  await expect(page.getByRole("region", { name: /Extreme/ })).toContainText("Extreme signal unavailable: BTC daily data is stale");
});

test("navigation: bottom bar on mobile, sidebar on desktop, active state marked", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  if (isMobile(page)) {
    await expect(page.locator(".bottom-nav")).toBeVisible();
    await expect(page.locator(".sidebar")).toBeHidden();
    await page.locator(".bottom-nav").getByRole("button", { name: "Scanner" }).click();
    await expect(page.locator(".bottom-nav").getByRole("button", { name: "Scanner" })).toHaveAttribute("aria-current", "page");
    const nav = await page.locator(".bottom-nav").boundingBox();
    const viewport = page.viewportSize()!;
    expect(Math.round((nav?.y ?? 0) + (nav?.height ?? 0))).toBe(viewport.height);
  } else {
    await expect(page.locator(".sidebar")).toBeVisible();
    await expect(page.locator(".bottom-nav")).toBeHidden();
    await page.locator(".sidebar").getByRole("button", { name: "Diagnostics" }).click();
    await expect(page.locator(".sidebar").getByRole("button", { name: "Diagnostics" })).toHaveAttribute("aria-current", "page");
  }
});

test("keyboard users reach controls with visible focus", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await expect(page.locator(".card").first()).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveText("Skip to content");
  await page.keyboard.press("Tab");
  const outline = await page.locator(":focus").evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(outline).not.toBe("none");
});

test("no execution or wallet functionality is exposed", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: /buy|sell|place order|connect wallet|leverage/i })).toHaveCount(0);
  await expect(page.locator("input[type=password]")).toHaveCount(0);
});

test("viewport matrix: no horizontal overflow, nav never covers content, 44px buttons", async ({ page }) => {
  test.setTimeout(240_000);
  await mockScan(page);
  for (const [width, height] of VIEWPORTS) {
    await page.setViewportSize({ width, height });
    for (const hash of ["#/overview", "#/scanner", "#/holdings", "#/research"]) {
      await page.goto(`/${hash}`);
      await expect(page.locator("#main .section, #main .rows, #main .cards").first()).toBeVisible();
      await page.locator("#main button[aria-expanded=false]").first().click({ timeout: 1_000 }).catch(() => undefined);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${width}x${height} ${hash}`).toBeLessThanOrEqual(0);
      const small = await page.locator("button:visible").evaluateAll((buttons) => buttons.filter((button) => { const r = button.getBoundingClientRect(); return r.height > 0 && r.height < 44; }).map((b) => b.textContent));
      expect(small, `${width}x${height} ${hash}`).toEqual([]);
      if (width < 1024) {
        const padding = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector("#main")!).paddingBottom));
        expect(padding).toBeGreaterThanOrEqual(60);
      }
    }
  }
});

test("an unreadable cached scan is discarded instead of crashing every load", async ({ page }) => {
  for (const cached of ["{}", JSON.stringify({ schemaVersion: 2, scannedAt: "2026-01-01T00:00:00Z", sourceHealth: {}, announcements: [], results: [{}] })]) {
    await page.addInitScript((value) => localStorage.setItem("crypto-scanner:v6:spot:last-scan", value), cached);
    const errors = collectErrors(page);
    await mockScan(page, { status: 503, body: { error: "down" } });
    await page.goto("/");
    await expect(page.getByRole("alert").filter({ hasText: "Scan failed: down" })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("crypto-scanner:v6:spot:last-scan"))).toBeNull();
    expect(errors.filter((error) => !error.includes("503"))).toEqual([]);
  }
});

test("a 200 response that is not a scan is an error, not data", async ({ page }) => {
  await mockScan(page);
  await page.route("**/api/scan**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<html>login</html>" }));
  await page.goto("/");
  await expect(page.getByRole("alert").filter({ hasText: "unreadable response" })).toBeVisible();
});

test("a malformed asset link opens the view", async ({ page }) => {
  await mockScan(page);
  await page.goto("/#/scanner/asset/%E0%A4%A");
  await expect(page.locator(".scan-rows .row").first()).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("long-open app refreshes holdings and daily data, and recovers when back online", async ({ page, context }) => {
  await page.clock.install();
  await mockScan(page);
  const calls = { holdings: 0, extreme: 0, scan: 0 };
  page.on("request", (request) => { for (const key of Object.keys(calls) as Array<keyof typeof calls>) if (request.url().includes(`/api/${key}`)) calls[key]++; });
  await page.goto("/#/holdings");
  await expect(page.getByRole("region", { name: /All markets/ }).locator(".card").first()).toBeVisible();
  expect(calls).toEqual({ holdings: 1, extreme: 1, scan: 1 });
  await page.clock.runFor(7 * 60_000);
  await expect.poll(() => calls.holdings).toBe(2);
  expect(calls.extreme).toBe(1);
  await page.clock.runFor(26 * 60_000);
  await expect.poll(() => calls.extreme).toBe(2);
  const before = calls.holdings;
  await page.getByRole("button", { name: "Scan", exact: true }).click();
  await expect.poll(() => calls.holdings).toBe(before + 1);
  let offline = true; // mocked routes ignore setOffline, so fail them explicitly
  await page.route("**/api/scan**", (route) => (offline ? route.abort("internetdisconnected") : route.fallback()));
  await context.setOffline(true);
  await expect(page.getByText(/^Offline\./)).toBeVisible();
  await page.clock.runFor(6 * 60_000);
  await expect(page.getByRole("alert").filter({ hasText: "Scan failed" })).toBeVisible();
  const scans = calls.scan;
  offline = false;
  await context.setOffline(false);
  await expect.poll(() => calls.scan).toBeGreaterThan(scans);
  await expect(page.getByRole("alert").filter({ hasText: "Scan failed" })).toHaveCount(0);
});
