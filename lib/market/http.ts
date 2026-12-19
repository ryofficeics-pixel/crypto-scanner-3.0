import { AsyncLocalStorage } from "node:async_hooks";
import type { ErrorCategory } from "./types";

export type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class MarketDataError extends Error {
  constructor(message: string, public readonly source: string, public readonly category: ErrorCategory = "network") {
    super(message);
    this.name = "MarketDataError";
  }
}

/** Per-request telemetry and request budget, scoped with AsyncLocalStorage so concurrent scans do not mix counts. */
export interface RequestTelemetry {
  requests: number;
  retries: number;
  bySource: Record<string, number>;
  /** Maximum outbound requests allowed in this scope. */
  budget: number;
}

export const telemetryStore = new AsyncLocalStorage<RequestTelemetry>();

export function newTelemetry(budget = 400): RequestTelemetry {
  return { requests: 0, retries: 0, bySource: {}, budget };
}

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const MAX_RETRY_AFTER_MS = 2_000;

export function categorizeStatus(status: number): ErrorCategory {
  if (status === 429) return "rate_limited";
  if (status === 418) return "ip_banned";
  if (status === 451 || status === 403) return "geo_restricted";
  if (status >= 500) return "http_5xx";
  return "http_4xx";
}

function retryDelay(response: Response | null, attempt: number): number | null {
  const header = response?.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    const ms = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(header) - Date.now();
    if (!Number.isFinite(ms)) return null;
    // Do not sleep longer than a serverless budget allows: give up instead.
    return ms > MAX_RETRY_AFTER_MS ? null : Math.max(0, ms);
  }
  const base = 150 * 2 ** attempt;
  return base + Math.floor(Math.random() * base);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET JSON with timeout, bounded retries for transient errors only, Retry-After handling,
 * categorized errors, and per-scope request budgeting. 418 (IP ban), 451/403 (geo restriction)
 * and other 4xx responses are never retried.
 */
export async function fetchJson(
  url: string,
  options: { timeoutMs?: number; retries?: number; fetcher?: Fetcher; source: string }
): Promise<unknown> {
  const { timeoutMs = 6_000, retries = 1, fetcher = fetch, source } = options;
  const telemetry = telemetryStore.getStore();

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (telemetry) {
      if (telemetry.requests >= telemetry.budget) {
        throw new MarketDataError(`${source} skipped: request budget of ${telemetry.budget} exhausted`, source, "budget_exceeded");
      }
      telemetry.requests++;
      telemetry.bySource[source.split(" ")[0] ?? source] = (telemetry.bySource[source.split(" ")[0] ?? source] ?? 0) + 1;
      if (attempt > 0) telemetry.retries++;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response | null = null;
    try {
      response = await fetcher(url, {
        cache: "no-store",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) {
        const category = categorizeStatus(response.status);
        if (attempt < retries && TRANSIENT_STATUS.has(response.status)) {
          const delay = retryDelay(response, attempt);
          if (delay !== null) { await sleep(delay); continue; }
        }
        throw new MarketDataError(`${source} returned HTTP ${response.status}`, source, category);
      }
      try {
        return await response.json();
      } catch {
        throw new MarketDataError(`${source} returned malformed JSON`, source, "malformed");
      }
    } catch (error) {
      if (error instanceof MarketDataError) throw error;
      const aborted = controller.signal.aborted;
      if (attempt === retries) {
        const reason = aborted ? `timed out after ${timeoutMs}ms` : error instanceof Error ? error.message : "request failed";
        throw new MarketDataError(`${source} request failed: ${reason}`, source, aborted ? "timeout" : "network");
      }
      const delay = retryDelay(null, attempt);
      if (delay) await sleep(delay);
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new MarketDataError(`${source} request failed`, source);
}

export function errorCategory(error: unknown): ErrorCategory {
  return error instanceof MarketDataError ? error.category : "network";
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "request failed";
}
