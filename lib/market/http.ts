export type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class MarketDataError extends Error {
  constructor(message: string, public readonly source: string) {
    super(message);
    this.name = "MarketDataError";
  }
}

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

export async function fetchJson(
  url: string,
  options: { timeoutMs?: number; retries?: number; fetcher?: Fetcher; source: string }
): Promise<unknown> {
  const { timeoutMs = 6_000, retries = 1, fetcher = fetch, source } = options;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(url, {
        cache: "no-store",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) {
        if (attempt < retries && TRANSIENT_STATUS.has(response.status)) continue;
        throw new MarketDataError(`${source} returned HTTP ${response.status}`, source);
      }
      try {
        return await response.json();
      } catch {
        throw new MarketDataError(`${source} returned malformed JSON`, source);
      }
    } catch (error) {
      if (error instanceof MarketDataError) throw error;
      if (attempt === retries) {
        const reason = error instanceof Error ? error.message : "request failed";
        throw new MarketDataError(`${source} request failed: ${reason}`, source);
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new MarketDataError(`${source} request failed`, source);
}
