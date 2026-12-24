"use client";

import { useEffect, useMemo, useState } from "react";
import { AssetDetail } from "./AssetDetail";
import { resultKey } from "./format";
import { scanHealth } from "./health";
import { Holdings } from "./Holdings";
import { AUTO_REFRESH_MS, STALE_AFTER_MS, useClock, useHashRoute, useJson, useOnline, usePrefs, useScan } from "./hooks";
import { AnnouncementsView, DiagnosticsView, MarketContextView, MoreMenu, SettingsView } from "./More";
import { Opportunities } from "./Opportunities";
import { Overview } from "./Overview";
import { Research } from "./Research";
import { Scanner } from "./Scanner";
import type { CarryResponse, ExtremeResponse, ScanMarket, ScanResponse, View } from "./types";
import { MORE_VIEWS, PRIMARY_VIEWS, VIEW_LABEL } from "./types";
import { Notice, Segmented } from "./ui";

export const APP_VERSION_LABEL = "5.0";

/** Daily data: refreshed often enough to pick up the 00:00 UTC close. */
const DAILY_MAX_AGE_MS = 30 * 60 * 1000;

const ICON: Record<string, string> = {
  overview: "M3 13h8V3H3zm10 8h8V11h-8zM3 21h8v-6H3zm10-18v6h8V3z",
  opportunities: "M12 2l3 7h7l-5.5 4.5L18 21l-6-4-6 4 1.5-7.5L2 9h7z",
  scanner: "M10 2a8 8 0 016.3 12.9l5.4 5.4-1.4 1.4-5.4-5.4A8 8 0 1110 2zm0 2a6 6 0 100 12 6 6 0 000-12z",
  holdings: "M6 2h12v20l-6-4-6 4z",
  more: "M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z",
};

function NavIcon({ view }: { view: View }) {
  const path = ICON[view] ?? ICON.more;
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path d={path} fill="currentColor" /></svg>;
}

export function ScannerApp() {
  const { prefs, ready, update } = usePrefs();
  const market = prefs.market;
  const { data, fromCache, loading, error, rescan } = useScan(market, ready, prefs.autoRefresh);
  const { route, go, openAsset, closeAsset } = useHashRoute();
  const online = useOnline();
  const now = useClock();
  const [extreme] = useJson<ExtremeResponse>("/api/extreme", DAILY_MAX_AGE_MS, prefs.autoRefresh);
  const [carryWanted, setCarryWanted] = useState(false);
  useEffect(() => { if (route.view === "research") setCarryWanted(true); }, [route.view]);
  const [carry] = useJson<CarryResponse>(carryWanted ? "/api/carry" : null, DAILY_MAX_AGE_MS, prefs.autoRefresh);
  // Holdings in both markets, loaded only when the Holdings view (or a holding's detail) is opened.
  const [holdingsWanted, setHoldingsWanted] = useState(false);
  useEffect(() => { if (route.view === "holdings") setHoldingsWanted(true); }, [route.view]);
  const [holdingsScan, retryHoldings] = useJson<ScanResponse>(holdingsWanted ? "/api/holdings" : null, AUTO_REFRESH_MS, prefs.autoRefresh);

  // `now` ticks every minute so staleness is re-evaluated without network polling.
  const stale = data ? Math.max(now, Date.now()) - new Date(data.scannedAt).getTime() > STALE_AFTER_MS : false;
  const health = scanHealth(market, data, error, loading, stale, fromCache, online);
  const assetResult = useMemo(() => {
    if (!route.asset) return null;
    const fromScan = data?.results.find((result) => resultKey(result) === route.asset);
    const fromHoldings = holdingsScan.status === "ok" ? holdingsScan.data.results.find((result) => resultKey(result) === route.asset) : undefined;
    return fromScan ?? fromHoldings ?? null;
  }, [route.asset, data, holdingsScan]);
  const navView: View = (MORE_VIEWS as string[]).includes(route.view) ? "more" : route.view;
  const setMarket = (value: ScanMarket) => { if (value !== market) update({ market: value }); };

  let content: React.ReactNode;
  switch (route.view) {
    case "opportunities": content = <Opportunities market={market} data={data} onOpen={openAsset} />; break;
    case "scanner": content = <Scanner key={market} market={market} data={data} onOpen={openAsset} />; break;
    case "holdings": content = <Holdings all={holdingsScan} onRetry={retryHoldings} extreme={extreme} onOpen={openAsset} />; break;
    case "more": content = <MoreMenu onGo={go} />; break;
    case "research": content = <Research extreme={extreme} carry={carry} />; break;
    case "context": content = <MarketContextView data={data} />; break;
    case "announcements": content = <AnnouncementsView data={data} />; break;
    case "diagnostics": content = <DiagnosticsView data={data} health={health} now={now} />; break;
    case "settings": content = <SettingsView prefs={prefs} onChange={update} />; break;
    default: content = <Overview market={market} data={data} health={health} extreme={extreme} now={now} onGo={go} onOpen={openAsset} />;
  }

  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <aside className="sidebar" aria-label="Sections">
        <p className="brand">Crypto Scanner <span>{APP_VERSION_LABEL}</span></p>
        <nav aria-label="Primary">
          <ul>
            {[...PRIMARY_VIEWS.filter((view) => view !== "more"), ...MORE_VIEWS].map((view) => (
              <li key={view}><button type="button" className="side-link" aria-current={route.view === view ? "page" : undefined} onClick={() => go(view)}>{VIEW_LABEL[view]}</button></li>
            ))}
          </ul>
        </nav>
        <p className="hint side-foot">Research and decision support. No orders, no wallet, no keys.</p>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <div className="topbar-row">
            <h1 className="title">Crypto Scanner <span>{APP_VERSION_LABEL}</span></h1>
            <button type="button" className="btn btn-primary scan-btn" onClick={() => { rescan(); if (holdingsWanted) retryHoldings(); }} disabled={loading || !online} aria-busy={loading}>{loading ? "Scanning…" : "Scan"}</button>
          </div>
          <Segmented<ScanMarket> className="market-select" label="Market" value={market} onChange={setMarket} options={[{ value: "spot", label: "Spot" }, { value: "futures", label: "Futures" }, { value: "combined", label: "Combined" }]} />
        </header>

        <main id="main" className="content" tabIndex={-1}>
          {!online && <Notice tone="neg" role="alert">Offline. Showing the last loaded data; scanning resumes when the connection returns.</Notice>}
          {error && <Notice tone="neg" role="alert">Scan failed: {error}. {data ? "Showing the previous result, marked stale or cached." : "No data to show."} <button type="button" className="btn-ghost" onClick={rescan}>Retry</button></Notice>}
          {data && (fromCache || stale) && <Notice tone="warn" role="status">{fromCache && loading ? "Cached scan shown while refreshing." : stale ? `Stale data: last scan ${new Date(data.scannedAt).toLocaleTimeString()}.` : "Cached scan."}</Notice>}
          {(route.view !== "overview") && <h2 className="view-title">{VIEW_LABEL[route.view]}</h2>}
          {content}
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Primary">
        {PRIMARY_VIEWS.map((view) => (
          <button type="button" key={view} aria-current={navView === view ? "page" : undefined} onClick={() => go(view)}>
            <NavIcon view={view} />
            <span>{VIEW_LABEL[view]}</span>
          </button>
        ))}
      </nav>

      {route.asset && <AssetDetail key={route.asset} result={assetResult} missingKey={route.asset} onClose={closeAsset} />}
    </div>
  );
}
