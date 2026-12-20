/**
 * UI measurement: horizontal overflow per viewport, DOM size, JS bytes, layout shift, and screenshots.
 * Runs against a production server (default http://127.0.0.1:3100) with API routes mocked from e2e fixtures.
 * Usage: tsx scripts/ui-measure.ts <label> [baseUrl]
 */
import { chromium, type Page } from "playwright";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const label = process.argv[2] ?? "run";
const base = process.argv[3] ?? "http://127.0.0.1:3100";
const fx = (name: string) => JSON.parse(readFileSync(`tests/e2e/fixtures/${name}.json`, "utf8"));
const fixtures: Record<string, unknown> = { spot: fx("scan-spot"), futures: fx("scan-futures"), combined: fx("scan-combined") };
const VIEWPORTS: Array<[number, number]> = [[320, 700], [360, 800], [375, 812], [390, 844], [412, 915], [430, 932], [768, 1024], [1024, 768], [1440, 900]];

async function mock(page: Page) {
  await page.route("**/api/extreme**", (route) => route.fulfill({ json: fx("extreme") }));
  await page.route("**/api/carry**", (route) => route.fulfill({ json: (() => { try { return fx("carry"); } catch { return {}; } })() }));
  await page.route("**/api/candles**", (route) => route.fulfill({ json: (() => { try { return fx("candles"); } catch { return {}; } })() }));
  await page.route("**/api/holdings**", (route) => route.fulfill({ json: (() => { try { return fx("holdings"); } catch { return {}; } })() }));
  await page.route("**/api/scan**", (route) => {
    const market = new URL(route.request().url()).searchParams.get("market") ?? "spot";
    return route.fulfill({ json: { ...(fixtures[market] as object), scannedAt: new Date().toISOString() } });
  });
}

(async () => {
  const browser = await chromium.launch();
  const out: Record<string, unknown> = { label, at: new Date().toISOString(), viewports: {} };
  mkdirSync("docs/ui/screenshots", { recursive: true });
  for (const [width, height] of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    let requests = 0;
    page.on("response", () => { requests++; });
    await mock(page);
    await page.addInitScript(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => { for (const entry of list.getEntries() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) if (!entry.hadRecentInput) (window as unknown as { __cls: number }).__cls += entry.value; }).observe({ type: "layout-shift", buffered: true });
    });
    const t0 = Date.now();
    await page.goto(base, { waitUntil: "networkidle" });
    const loadMs = Date.now() - t0;
    await page.waitForTimeout(500);
    const metrics = await page.evaluate(() => ({
      overflowPx: document.documentElement.scrollWidth - window.innerWidth,
      domNodes: document.getElementsByTagName("*").length,
      cls: (window as unknown as { __cls: number }).__cls,
      fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null,
      scrollHeight: document.documentElement.scrollHeight,
      scriptKB: Math.round((performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((entry) => entry.initiatorType === "script" || entry.name.endsWith(".js")).reduce((sum, entry) => sum + entry.decodedBodySize, 0) / 1024),
      apiRequests: (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).filter((entry) => entry.name.includes("/api/")).map((entry) => new URL(entry.name).pathname),
    }));
    (out.viewports as Record<string, unknown>)[`${width}x${height}`] = { ...metrics, loadMs, requests };
    if (width === 360 || width === 1440) await page.screenshot({ path: `docs/ui/screenshots/${label}-${width}.png`, fullPage: false });
    await context.close();
  }
  await browser.close();
  writeFileSync(`docs/ui/measure-${label}.json`, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 1));
})();
