/**
 * Screenshots of each view (mocked API from e2e fixtures) for visual review: docs/ui/screenshots/<view>-<width>.png
 * Usage: tsx scripts/ui-screens.ts [baseUrl]
 */
import { chromium, type Page } from "playwright";
import { readFileSync } from "node:fs";

const base = process.argv[2] ?? "http://127.0.0.1:3100";
const fx = (name: string) => JSON.parse(readFileSync(`tests/e2e/fixtures/${name}.json`, "utf8"));
async function mock(page: Page) {
  await page.route("**/api/extreme**", (route) => route.fulfill({ json: fx("extreme") }));
  await page.route("**/api/carry**", (route) => route.fulfill({ json: fx("carry") }));
  await page.route("**/api/candles**", (route) => route.fulfill({ json: fx("candles") }));
  await page.route("**/api/holdings**", (route) => route.fulfill({ json: { ...(fx("holdings") as object), scannedAt: new Date().toISOString() } }));
  await page.route("**/api/scan**", (route) => {
    const market = new URL(route.request().url()).searchParams.get("market") ?? "spot";
    return route.fulfill({ json: { ...fx(`scan-${market}`), scannedAt: new Date().toISOString() } });
  });
}
const SHOTS: Array<{ name: string; hash: string; market?: string; width: number; height: number; full?: boolean; asset?: boolean }> = [
  { name: "mobile-overview", hash: "#/overview", width: 360, height: 800, full: true },
  { name: "mobile-spot-opportunities", hash: "#/opportunities", width: 360, height: 800, full: true },
  { name: "mobile-futures-opportunities", hash: "#/opportunities", market: "futures", width: 360, height: 800, full: true },
  { name: "mobile-combined-scanner", hash: "#/scanner", market: "combined", width: 360, height: 800, full: true },
  { name: "mobile-holdings", hash: "#/holdings", width: 360, height: 800, full: true },
  { name: "mobile-research", hash: "#/research", width: 360, height: 800, full: true },
  { name: "mobile-asset-detail", hash: "#/scanner", width: 360, height: 800, asset: true },
  { name: "mobile-320-overview", hash: "#/overview", width: 320, height: 700 },
  { name: "desktop-overview", hash: "#/overview", width: 1440, height: 900, full: true },
  { name: "desktop-scanner", hash: "#/scanner", market: "combined", width: 1440, height: 900 },
  { name: "desktop-asset-detail", hash: "#/scanner", width: 1440, height: 900, asset: true },
];
(async () => {
  const browser = await chromium.launch();
  for (const shot of SHOTS) {
    const context = await browser.newContext({ viewport: { width: shot.width, height: shot.height }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await mock(page);
    if (shot.market) await page.addInitScript((market) => localStorage.setItem("crypto-scanner:prefs", JSON.stringify({ market, autoRefresh: false })), shot.market);
    await page.goto(`${base}/${shot.hash}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(400);
    if (shot.asset) { await page.locator(".scan-rows .row").first().click(); await page.waitForTimeout(1200); }
    await page.screenshot({ path: `docs/ui/screenshots/${shot.name}.png`, fullPage: shot.full ?? false });
    await context.close();
  }
  await browser.close();
})();
