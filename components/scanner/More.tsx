"use client";

import { formatAge, formatTime, pct, readable } from "./format";
import { SOURCE_NAME, type Health } from "./health";
import type { Prefs } from "./hooks";
import type { ScanResponse, View } from "./types";
import { MORE_VIEWS, VIEW_LABEL } from "./types";
import { Metric, Notice, Section, Skeleton, SourceTag } from "./ui";

const MORE_HINT: Partial<Record<View, string>> = {
  research: "Extreme, funding carry, backtests, failed experiments",
  context: "Breadth, BTC/ETH regime",
  announcements: "Recent Binance listing notices",
  diagnostics: "Sources, failures, fallbacks, requests",
  settings: "Auto-refresh, cache",
};

export function MoreMenu({ onGo }: { onGo: (view: View) => void }) {
  return (
    <nav aria-label="More sections">
      <ul className="rows">
        {MORE_VIEWS.map((view) => (
          <li key={view}><button type="button" className="row" onClick={() => onGo(view)}><span className="row-main"><strong>{VIEW_LABEL[view]}</strong><span className="row-sub">{MORE_HINT[view]}</span></span><span className="row-end" aria-hidden="true">›</span></button></li>
        ))}
      </ul>
      <p className="hint">Spot, perpetual and combined markets are switched with the market selector at the top of every screen.</p>
    </nav>
  );
}

export function MarketContextView({ data }: { data: ScanResponse | null }) {
  if (!data) return <Skeleton lines={4} />;
  const b = data.breadth;
  const ctx = (label: string, c: ScanResponse["marketContext"] extends infer T ? T extends { btc: infer C } ? C : never : never) => (
    <Metric label={label} value={c && c.available !== false ? readable(c.riskMode) : "Unavailable"} tone={!c || c.available === false ? "warn" : undefined} sub={c && c.available !== false ? `4h ${c.btcTrend4h} · 1h ${c.btcTrend1h} · ${c.btcVolatility} vol` : undefined} />
  );
  return (
    <div className="view-grid">
      <Section title={`Regime: ${b ? readable(b.regime) : "unknown"}`} id="ctx-regime" className="span-2">
        {b ? <p className="detail-line">{b.regimeReason}</p> : <Notice tone="warn">Breadth unavailable for this scan.</Notice>}
        <dl className="metrics metrics-4">
          {ctx("BTC (scan context)", data.marketContext?.btc ?? null)}
          {ctx("ETH", data.marketContext?.eth ?? null)}
          {b && <>
            <Metric label="Advancers / decliners" value={`${b.universe.advancers} / ${b.universe.decliners}`} sub={`${b.universe.universeCount} instruments`} />
            <Metric label="Median 24h" value={pct(b.universe.median24hChangePct)} />
            <Metric label="24h dispersion" value={b.universe.dispersion24hPct === null ? "n/a" : `${b.universe.dispersion24hPct.toFixed(1)} pp`} />
            <Metric label="Sample above 4h EMA 20/50/200" value={[b.sample.pctAboveEma20, b.sample.pctAboveEma50, b.sample.pctAboveEma200].map((value) => (value === null ? "n/a" : `${value.toFixed(0)}%`)).join(" / ")} sub={`${b.sample.sampleSize} deep-scanned (pre-selected, biased)`} />
          </>}
        </dl>
        {b && <p className="hint">{b.method}</p>}
      </Section>
    </div>
  );
}

export function AnnouncementsView({ data }: { data: ScanResponse | null }) {
  if (!data) return <Skeleton lines={3} />;
  const state = data.sourceHealth.announcements?.state;
  return (
    <Section title="Binance listing notices" id="ann">
      {state && state !== "ok" && <Notice tone="warn">Announcements source: {readable(state)}{data.sourceHealth.announcements?.detail ? ` — ${data.sourceHealth.announcements.detail}` : ""}</Notice>}
      {data.announcements.length === 0 ? <p className="hint">No recent listing notices.</p> : (
        <ul className="rows">{data.announcements.slice(0, 20).map((item) => <li key={`${item.symbol}:${item.publishDate}`} className="row static"><span className="row-main"><strong>{item.symbol}</strong><span className="row-sub">{item.title}</span></span><span className="row-end hint">{formatTime(item.publishDate)}</span></li>)}</ul>
      )}
    </Section>
  );
}

export function DiagnosticsView({ data, health, now }: { data: ScanResponse | null; health: Health; now: number }) {
  return (
    <div className="view-grid">
      <Section title={`Status: ${health.label}`} id="dx-status" className="span-2">
        {health.reasons.length ? <ul className="reasons">{health.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : <p className="hint">All required sources healthy; no failed instruments.</p>}
        {data && (
          <dl className="metrics metrics-4">
            <Metric label="Last scan" value={formatAge(data.scannedAt, now)} sub={formatTime(data.scannedAt)} />
            <Metric label="Duration" value={`${(data.durationMs / 1000).toFixed(1)}s`} />
            <Metric label="Upstream requests" value={data.requestStats?.total ?? "n/a"} />
            <Metric label="Deep scans ok / failed" value={`${data.successfulScanCount} / ${data.failedScanCount}`} />
            <Metric label="Perp provider" value={data.futuresProvider ?? "n/a"} />
            <Metric label="Signal version" value={data.signalVersion ?? "n/a"} />
          </dl>
        )}
      </Section>
      {data && (
        <Section title="Data sources" id="dx-sources" className="span-2">
          <ul className="rows">
            {Object.entries(data.sourceHealth).filter(([, status]) => status).map(([name, status]) => (
              <li key={name} className="row static"><span className="row-main"><strong>{SOURCE_NAME[name] ?? readable(name)}</strong>{status!.detail && <span className="row-sub">{status!.detail}</span>}</span><span className="row-end"><SourceTag state={status!.state} /></span></li>
            ))}
          </ul>
          <p className="hint">Required: Binance spot for spot scans, the selected perp provider for perpetual scans. Gate is the fallback/cross-check; announcements and derivatives are optional and degrade visibly.</p>
        </Section>
      )}
      {data?.failures && data.failures.length > 0 && (
        <Section title={`Failed instruments · ${data.failures.length}`} id="dx-failures" className="span-2">
          <ul className="mono-list">{data.failures.map((item) => <li key={item}>{item}</li>)}</ul>
        </Section>
      )}
    </div>
  );
}

export function SettingsView({ prefs, onChange }: { prefs: Prefs; onChange: (patch: Partial<Prefs>) => void }) {
  const clear = () => { try { Object.keys(localStorage).filter((key) => key.startsWith("crypto-scanner:v6")).forEach((key) => localStorage.removeItem(key)); } catch { /* storage disabled */ } };
  return (
    <Section title="Settings" id="settings">
      <label className="toggle">
        <input type="checkbox" checked={prefs.autoRefresh} onChange={(event) => onChange({ autoRefresh: event.target.checked })} />
        <span>Auto-refresh the scan every 5 minutes while the app is visible</span>
      </label>
      <button type="button" className="btn" onClick={clear}>Clear cached scans</button>
      <p className="hint">Stored on this device only: market selection, auto-refresh and the last scan per market. No account, wallet or API key is used.</p>
      <p className="hint">Charts: TradingView Lightweight Charts™ (Apache-2.0), © TradingView, Inc. — tradingview.com.</p>
    </Section>
  );
}
