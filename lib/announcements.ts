// This website endpoint is undocumented and optional. Failures are reported
// through source health and never block the required Binance spot scan.

const ANNOUNCEMENTS_URL =
  "https://www.binance.com/bapi/composite/v1/public/cms/article/list/query";

const NEW_LISTING_CATALOG_ID = 48;
const MAX_ANNOUNCEMENT_AGE_HOURS = 168;

export interface ListingAnnouncement {
  symbol: string;
  title: string;
  publishDate: number;
  ageHours: number;
}

export interface AnnouncementResult {
  announcements: ListingAnnouncement[];
  health: { state: "ok" | "degraded" | "failed"; detail?: string; critical?: boolean };
}

function extractSymbol(title: string): string | null {
  const match = title.match(/\(([A-Z0-9]{2,10})\)/);
  return match ? match[1] : null;
}

function isGenuineSpotListingTitle(title: string): boolean {
  return /^Binance Will List\b/i.test(title.trim());
}

export async function getNewListingAnnouncementsWithHealth(fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch): Promise<AnnouncementResult> {
  // The endpoint answers HTTP 400 for page sizes other than 10, 20 or 50. 20 notices cover well over the 7-day window.
  const url = `${ANNOUNCEMENTS_URL}?type=1&catalogId=${NEW_LISTING_CATALOG_ID}&pageNo=1&pageSize=20`;

  let json: unknown;
  try {
    const res = await fetcher(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5000) // don't let a slow/dead endpoint stall the caller
    });
    if (!res.ok) {
      return { announcements: [], health: { state: "failed", detail: `announcement endpoint returned HTTP ${res.status}` } };
    }
    json = await res.json();
  } catch (error) {
    return {
      announcements: [],
      health: { state: "failed", detail: error instanceof Error ? error.message : "request failed" },
    };
  }

  const root = json && typeof json === "object" ? json as Record<string, unknown> : null;
  const data = root?.data && typeof root.data === "object" ? root.data as Record<string, unknown> : null;
  const catalogs = Array.isArray(data?.catalogs) ? data.catalogs : null;
  const firstCatalog = catalogs?.[0] && typeof catalogs[0] === "object" ? catalogs[0] as Record<string, unknown> : null;
  const articles = firstCatalog?.articles;
  if (!Array.isArray(articles)) {
    return { announcements: [], health: { state: "failed", detail: "announcement payload was malformed" } };
  }
  const now = Date.now();
  const bySymbol = new Map<string, ListingAnnouncement>();

  for (const item of articles) {
    if (!item || typeof item !== "object") continue;
    const article = item as Record<string, unknown>;
    if (typeof article.title !== "string" || typeof article.releaseDate !== "number") continue;
    if (!isGenuineSpotListingTitle(article.title)) continue;

    const symbol = extractSymbol(article.title);
    if (!symbol) continue;

    const ageHours = (now - article.releaseDate) / 3_600_000;
    if (ageHours > MAX_ANNOUNCEMENT_AGE_HOURS || ageHours < 0) continue;

    const existing = bySymbol.get(symbol);
    if (!existing || article.releaseDate < existing.publishDate) {
      bySymbol.set(symbol, { symbol, title: article.title, publishDate: article.releaseDate, ageHours });
    }
  }

  return {
    announcements: Array.from(bySymbol.values()).sort((a, b) => a.ageHours - b.ageHours),
    health: { state: "ok" },
  };
}

export async function getNewListingAnnouncements(): Promise<ListingAnnouncement[]> {
  return (await getNewListingAnnouncementsWithHealth()).announcements;
}
