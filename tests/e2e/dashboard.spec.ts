import { expect, test, type Page } from "@playwright/test";
import spot from "./fixtures/scan-spot.json";
import futures from "./fixtures/scan-futures.json";
import combined from "./fixtures/scan-combined.json";
import extreme from "./fixtures/extreme.json";

const fixtures: Record<string, unknown> = { spot, futures, combined };

async function mockScan(page: Page, override?: { status: number; body: unknown }) {
  await page.route("**/api/extreme**", (route) => route.fulfill({ json: extreme }));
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
  page.on("response", (response) => { if (response.status() >= 400 && !response.url().includes("/api/scan")) errors.push(`${response.status()} ${response.url()}`); });
  return errors;
}

test("dashboard loads with market state, health and distinguishable cards", async ({ page }) => {
  const errors = collectErrors(page);
  await mockScan(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Market state/ })).toBeVisible();
  await expect(page.getByLabel("Market data source health")).toContainText("Binance spot");
  await expect(page.locator(".result-card").first()).toBeVisible();
  await expect(page.locator(".market-spot").first()).toBeVisible();
  await expect(page.getByText(/not a probability/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("market selector switches between spot, perpetuals and combined", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await page.getByRole("group", { name: "Market" }).getByRole("button", { name: "Perpetuals" }).click();
  await expect(page.locator(".market-perp").first()).toBeVisible();
  await expect(page.locator(".market-spot")).toHaveCount(0);
  await page.getByRole("button", { name: "Combined" }).click();
  await expect(page.locator(".market-perp").first()).toBeVisible();
  await expect(page.locator(".market-spot").first()).toBeVisible();
  await expect(page.locator(".direction-short").first()).toBeVisible();
});

test("filters narrow results and evidence opens", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Combined" }).click();
  await expect(page.locator(".direction-short").first()).toBeVisible();
  await page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Short" }).click();
  await expect(page.locator(".result-card")).toHaveCount(1);
  await page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Long" }).click();
  await expect(page.locator(".result-card .direction-short")).toHaveCount(0);
  const toggle = page.getByRole("button", { name: "Show evidence" }).first();
  await toggle.click();
  await expect(page.getByRole("table").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Hide evidence" }).first()).toHaveAttribute("aria-expanded", "true");
  await page.getByLabel("Minimum score").selectOption("80");
  await expect(page.getByText("No results match these filters")).toBeVisible();
});

test("spot mode never offers a short filter", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await expect(page.locator(".result-card").first()).toBeVisible();
  await expect(page.getByRole("group", { name: "Direction" }).getByRole("button", { name: "Short" })).toHaveCount(0);
  await expect(page.locator(".direction-short")).toHaveCount(0);
});

test("error state renders with retry", async ({ page }) => {
  await mockScan(page, { status: 502, body: { error: "Binance 24h tickers returned HTTP 503" } });
  await page.goto("/");
  await expect(page.locator(".error-state[role=alert]")).toContainText("HTTP 503");
  await expect(page.getByRole("button", { name: "Retry scan" })).toBeVisible();
});

test("degraded sources are visible", async ({ page }) => {
  const degraded = { ...(spot as Record<string, any>), sourceHealth: { ...(spot as Record<string, any>).sourceHealth, gateSpot: { state: "failed", detail: "Gate spot tickers returned HTTP 503" } } };
  await mockScan(page, { status: 200, body: degraded });
  await page.goto("/");
  await expect(page.locator(".source-failed").filter({ hasText: "Gate spot" })).toBeVisible();
});

test("keyboard users can reach controls with visible focus", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await expect(page.locator(".result-card").first()).toBeVisible();
  await page.keyboard.press("Tab");
  const focused = page.locator(":focus");
  await expect(focused).toHaveText(/Run scan|Scanning/);
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveText(/Why this strategy/);
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveText("Spot");
  const outline = await page.locator(":focus").evaluate((element) => getComputedStyle(element).outlineStyle);
  expect(outline).not.toBe("none");
});

test("no horizontal overflow and 44px touch targets", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Combined" }).click();
  await page.getByRole("button", { name: "Show evidence" }).first().click();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const small = await page.locator("button").evaluateAll((buttons) => buttons.filter((button) => { const r = button.getBoundingClientRect(); return r.height > 0 && r.height < 44; }).length);
  expect(small).toBe(0);
});

test("title shows version 4.2 and pinned holdings are badged and filterable", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  await expect(page).toHaveTitle("Crypto Scanner 4.2");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("4.2");
  await expect(page.locator(".holding-badge").first()).toBeVisible();
  await page.getByLabel("Holdings only").check();
  const cards = page.locator(".result-card");
  await expect(cards.first()).toBeVisible();
  const total = await cards.count();
  expect(total).toBeGreaterThan(0);
  expect(await page.locator(".result-card .holding-badge").count()).toBe(total);
  await expect(page.getByText("Spot · Gate").first()).toBeVisible();
});

test("Extreme strategy panel shows the labelled BTC trend signal and research evidence", async ({ page }) => {
  await mockScan(page);
  await page.goto("/");
  const panel = page.getByRole("region", { name: /EXTREME/ });
  await expect(panel).toBeVisible();
  await expect(panel.locator(".extreme-label")).toHaveText("EXTREME");
  await expect(panel.locator(".extreme-state")).toHaveText("Hold BTC");
  const holdings = panel.getByLabel("Holdings under the Extreme rule");
  await expect(holdings).toContainText("Unvalidated");
  await expect(holdings.getByRole("row", { name: /ZEREBRO/ })).toContainText("Cash");
  await expect(holdings.getByRole("row", { name: /ZEREBRO/ })).toContainText("Gate spot");
  await expect(holdings.getByRole("row", { name: /EVAA/ })).toContainText("Unavailable: EVAAUSDT daily data is stale");
  await panel.getByText(/Why this strategy/).click();
  await expect(panel.locator("details").getByRole("table")).toContainText("Search winner (rejected)");
  await expect(panel).toContainText("not financial advice");
});

test("Extreme panel fails closed when its data is unavailable", async ({ page }) => {
  await mockScan(page);
  await page.route("**/api/extreme**", (route) => route.fulfill({ status: 502, json: { error: "BTC daily data is stale" } }));
  await page.goto("/");
  await expect(page.getByRole("region", { name: /EXTREME/ })).toContainText("Extreme signal unavailable: BTC daily data is stale");
});
