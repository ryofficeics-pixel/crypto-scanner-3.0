"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScanMarket, ScanResponse, View } from "./types";
import { isScanResponse } from "./payload";
import { MORE_VIEWS, PRIMARY_VIEWS } from "./types";

export const AUTO_REFRESH_MS = 5 * 60 * 1000;
export const STALE_AFTER_MS = 10 * 60 * 1000;
const cacheKey = (market: ScanMarket) => `crypto-scanner:v6:${market}:last-scan`;
const PREF_KEY = "crypto-scanner:prefs";

export interface Prefs { market: ScanMarket; autoRefresh: boolean }
const DEFAULT_PREFS: Prefs = { market: "spot", autoRefresh: true };

/** Preferences persisted in localStorage. `ready` is false until read, so the first scan uses the stored market. */
export function usePrefs() {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(PREF_KEY) ?? "{}") as Partial<Prefs>;
      setPrefs({
        market: raw.market === "futures" || raw.market === "combined" || raw.market === "spot" ? raw.market : DEFAULT_PREFS.market,
        autoRefresh: typeof raw.autoRefresh === "boolean" ? raw.autoRefresh : DEFAULT_PREFS.autoRefresh,
      });
    } catch { /* storage disabled */ }
    setReady(true);
  }, []);
  const update = useCallback((patch: Partial<Prefs>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      try { localStorage.setItem(PREF_KEY, JSON.stringify(next)); } catch { /* storage disabled */ }
      return next;
    });
  }, []);
  return { prefs, ready, update };
}

function loadCached(market: ScanMarket): ScanResponse | null {
  try {
    const raw = localStorage.getItem(cacheKey(market));
    if (!raw) return null;
    const cached: unknown = JSON.parse(raw);
    if (isScanResponse(cached)) return cached;
    localStorage.removeItem(cacheKey(market));
    return null;
  } catch {
    return null;
  }
}

/** Remove every cached scan (used by Settings and by the crash screen). */
export function clearCachedScans(): void {
  try { Object.keys(localStorage).filter((key) => key.startsWith("crypto-scanner:v6")).forEach((key) => localStorage.removeItem(key)); } catch { /* storage disabled */ }
}

/** Run `check` when the app comes back to the foreground or online. Phones freeze timers in the background. */
function useWake(check: (event: "visible" | "online") => void) {
  const latest = useRef(check);
  useEffect(() => { latest.current = check; });
  useEffect(() => {
    const visible = () => { if (document.visibilityState === "visible") latest.current("visible"); };
    const online = () => latest.current("online");
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", online);
    return () => { document.removeEventListener("visibilitychange", visible); window.removeEventListener("online", online); };
  }, []);
}

/** One scan request at a time per market; cached result shown (labelled) while refreshing. */
export function useScan(market: ScanMarket, enabled: boolean, autoRefresh: boolean) {
  const [data, setData] = useState<ScanResponse | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nextScanAt, setNextScanAt] = useState<number | null>(null);
  const controller = useRef<AbortController | null>(null);
  const lastAttempt = useRef(0);

  const run = useCallback(async (target: ScanMarket) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    lastAttempt.current = Date.now();
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/scan?market=${target}`, { cache: "no-store", signal: abort.signal });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((payload as { error?: string }).error ?? `Scan returned HTTP ${response.status}`);
      if (!isScanResponse(payload)) throw new Error("Scan returned an unreadable response");
      const scan = payload;
      setData(scan);
      setFromCache(false);
      try { localStorage.setItem(cacheKey(target), JSON.stringify(scan)); } catch { /* storage full or disabled */ }
    } catch (cause) {
      if (abort.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "Scan failed. Check the connection and retry.");
    } finally {
      if (!abort.signal.aborted) {
        setLoading(false);
        setNextScanAt(Date.now() + AUTO_REFRESH_MS);
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const cached = loadCached(market);
    setData(cached);
    setFromCache(cached !== null);
    run(market);
    return () => controller.current?.abort();
  }, [market, enabled, run]);

  useEffect(() => {
    if (!autoRefresh || nextScanAt === null) return;
    const timer = setTimeout(() => { if (document.visibilityState === "visible") run(market); else setNextScanAt(Date.now() + AUTO_REFRESH_MS); }, Math.max(0, nextScanAt - Date.now()));
    return () => clearTimeout(timer);
  }, [nextScanAt, autoRefresh, run, market]);

  useWake((event) => {
    if (!enabled || loading) return;
    const overdue = autoRefresh && Date.now() - lastAttempt.current >= AUTO_REFRESH_MS;
    if (overdue || (event === "online" && error)) run(market);
  });

  const rescan = useCallback(() => run(market), [run, market]);
  return { data, fromCache, loading, error, rescan, nextScanAt };
}

export type JsonState<T> = { status: "loading" } | { status: "ok"; data: T } | { status: "error"; error: string };

const RETRY_AFTER_MS = 60_000;

/**
 * GET a JSON endpoint, again once the loaded data is older than `maxAgeMs` (a minute after a failure) while the app is visible.
 * Loaded data stays on screen during a refresh. Errors carry the server's `error` message; nothing is substituted.
 */
export function useJson<T>(url: string | null, maxAgeMs: number, autoRefresh: boolean): [JsonState<T>, () => void] {
  const [state, setState] = useState<JsonState<T>>({ status: "loading" });
  const [nonce, setNonce] = useState(0);
  const settledAt = useRef<number | null>(null);
  const loadedUrl = useRef<string | null>(null);
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    settledAt.current = null;
    const sameUrl = loadedUrl.current === url;
    loadedUrl.current = url;
    setState((current) => (sameUrl && current.status === "ok" ? current : { status: "loading" }));
    fetch(url, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error((payload as { error?: string } | null)?.error ?? `HTTP ${response.status}`);
        if (payload === null || typeof payload !== "object") throw new Error("unreadable response");
        settledAt.current = Date.now();
        setState({ status: "ok", data: payload as T });
      })
      .catch((cause) => {
        if (abort.signal.aborted) return;
        settledAt.current = Date.now();
        setState({ status: "error", error: cause instanceof Error ? cause.message : "unavailable" });
      });
    return () => abort.abort();
  }, [url, nonce]);
  const refresh = useCallback(() => setNonce((value) => value + 1), []);
  const refreshIfOld = () => {
    if (!autoRefresh || !url || settledAt.current === null || document.visibilityState !== "visible") return;
    if (Date.now() - settledAt.current >= (state.status === "error" ? RETRY_AFTER_MS : maxAgeMs)) refresh();
  };
  useWake(refreshIfOld);
  const tick = useRef(refreshIfOld);
  useEffect(() => { tick.current = refreshIfOld; });
  useEffect(() => {
    const timer = setInterval(() => tick.current(), RETRY_AFTER_MS);
    return () => clearInterval(timer);
  }, []);
  return [state, refresh];
}

export interface Route { view: View; asset: string | null }

export function parseHash(hash: string): Route {
  const [rawView, marker, ...rest] = hash.replace(/^#\/?/, "").split("/");
  const known = [...PRIMARY_VIEWS, ...MORE_VIEWS] as string[];
  const view = (known.includes(rawView) ? rawView : "overview") as View;
  let asset: string | null = null;
  // A truncated or hand-edited link must open the view, not crash the app.
  if (marker === "asset" && rest.length) try { asset = decodeURIComponent(rest.join("/")); } catch { /* malformed link */ }
  return { view, asset };
}

/** Hash routing: in-page navigation without reloads; Android back closes the asset detail and returns to the previous view. */
export function useHashRoute() {
  const [route, setRoute] = useState<Route>({ view: "overview", asset: null });
  const openedInApp = useRef(false);
  useEffect(() => {
    const sync = () => setRoute(parseHash(window.location.hash));
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const go = useCallback((view: View) => {
    window.location.hash = `/${view}`;
    window.scrollTo({ top: 0 });
  }, []);
  const openAsset = useCallback((key: string) => {
    openedInApp.current = true;
    window.location.hash = `/${parseHash(window.location.hash).view}/asset/${encodeURIComponent(key)}`;
  }, []);
  const closeAsset = useCallback(() => {
    const current = parseHash(window.location.hash);
    if (!current.asset) return;
    if (openedInApp.current) { openedInApp.current = false; window.history.back(); }
    else window.location.hash = `/${current.view}`;
  }, []);
  return { route, go, openAsset, closeAsset };
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  return online;
}

export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

/** Re-render once a minute so relative ages ("3m ago") stay honest without polling the network. */
export function useClock(ms = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}
