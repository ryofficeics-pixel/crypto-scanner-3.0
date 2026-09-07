"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScanResult, SetupStatus } from "@/lib/scoring";
import type { SourceHealth, SourceState } from "@/lib/market/types";
import type { ListingAnnouncement } from "@/lib/announcements";

interface ScanResponse {
  scannedAt: string;
  durationMs: number;
  candidateUniverseCount: number;
  deepScanCount: number;
  successfulScanCount: number;
  failedScanCount: number;
  sourceHealth: SourceHealth;
  announcements: ListingAnnouncement[];
  results: ScanResult[];
}

type ResultFilter = "ALL" | SetupStatus;
const AUTO_REFRESH_MS = 5 * 60 * 1000;
const CACHE_KEY = "crypto-scanner:v5:last-scan";

function formatPrice(value: number): string {
  if (value >= 1_000) return value.toFixed(0);
  if (value >= 1) return value.toFixed(3);
  if (value >= 0.01) return value.toFixed(4);
  return value.toFixed(6);
}

function formatAge(iso: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1_000));
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)}m ago`;
}

function readable(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function loadCached(): ScanResponse | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) as ScanResponse : null;
  } catch {
    return null;
  }
}

function SourceBadge({ name, state, detail }: { name: string; state: SourceState; detail?: string }) {
  return <span className={`source source-${state}`}>{name}: {state}{detail && <small>{detail}</small>}</span>;
}

function SourceHealthBar({ health }: { health: SourceHealth }) {
  return (
    <section className="source-bar" aria-label="Market data source health">
      <SourceBadge name="Binance" {...health.binanceSpot} />
      <SourceBadge name="Gate" {...health.gateSpot} />
      <SourceBadge name="Funding" {...health.binanceFutures} />
      <SourceBadge name="Listings" {...health.announcements} />
    </section>
  );
}

function ScanSummary({ data }: { data: ScanResponse }) {
  const actionable = data.results.filter((result) => result.status === "READY" || result.status === "WAITING_ENTRY").length;
  return (
    <section className="summary" aria-label="Scan summary">
      <span><strong>{data.deepScanCount}</strong> deep scans</span>
      <span><strong>{actionable}</strong> actionable</span>
      <span><strong>{data.failedScanCount}</strong> failed</span>
      <span><strong>{(data.durationMs / 1_000).toFixed(1)}s</strong> runtime</span>
    </section>
  );
}

function AnnouncementsPanel({ announcements }: { announcements: ListingAnnouncement[] }) {
  if (announcements.length === 0) return null;
  return (
    <section className="panel" aria-labelledby="listing-heading">
      <h2 id="listing-heading">Recent Binance listing notices</h2>
      {announcements.slice(0, 5).map((item) => (
        <div className="announcement" key={`${item.symbol}:${item.publishDate}`}>
          <strong>{item.symbol}</strong>
          <span>{item.title}</span>
        </div>
      ))}
    </section>
  );
}

function ResultCard({ result }: { result: ScanResult }) {
  const [expanded, setExpanded] = useState(false);
  const evidence = Object.entries(result.setup.evidenceFamilies) as Array<[string, number]>;
  const entryState = result.entryTriggered ? "Triggered" : result.entryType === "LIMIT" ? "Not triggered" : "Confirmation required";
  const detailId = `evidence-${result.symbol.toLowerCase()}`;

  return (
    <article className="result-card">
      <div className="result-summary">
        <div className="result-heading">
          <div>
            <div className="symbol-line">
              <strong>{result.symbol.replace("USDT", "")}</strong><span>/USDT</span>
              <span className={`status status-${result.status.toLowerCase()}`}>{readable(result.status)}</span>
            </div>
            <h2>{readable(result.setup.type)}</h2>
            <p>Quality {result.setup.qualityScore}/100, 4h {result.trend4h}, market {readable(result.marketContext.riskMode)}</p>
          </div>
          <div className="market-price">
            <strong>${formatPrice(result.price)}</strong>
            <span className={result.priceChangePercent >= 0 ? "positive" : "negative"}>
              {result.priceChangePercent >= 0 ? "+" : ""}{result.priceChangePercent.toFixed(2)}%
            </span>
          </div>
        </div>

        <dl className="trade-plan">
          <div><dt>Entry</dt><dd>{readable(result.entryType)} ${formatPrice(result.entry)}<small>{entryState}</small></dd></div>
          <div><dt>Stop</dt><dd>${formatPrice(result.stopLoss)}</dd></div>
          <div><dt>Target</dt><dd>${formatPrice(result.takeProfit1)}</dd></div>
          <div><dt>R:R</dt><dd>{result.riskRewardT1.toFixed(1)}R</dd></div>
        </dl>
      </div>

      <div className="card-meta">
        <span>Price source: {readable(result.priceValidationStatus)}</span>
        <button
          className="evidence-toggle"
          type="button"
          onClick={() => setExpanded((current) => !current)}
          aria-expanded={expanded}
          aria-controls={detailId}
        >
          {expanded ? "Hide evidence" : "Show evidence"}
        </button>
      </div>

      {expanded && (
        <div className="result-detail" id={detailId}>
          <h3>Evidence families</h3>
          <div className="evidence-grid">
            {evidence.map(([family, score]) => (
              <div key={family}>
                <span>{readable(family)}</span>
                <strong>{Math.round(score * 100)}</strong>
              </div>
            ))}
          </div>
          {result.candidateReasons.length > 0 && <p><strong>Selected because:</strong> {result.candidateReasons.join(", ")}</p>}
          <p>{result.reason}</p>
          {result.setup.warnings.map((warning) => <p className="warning" key={warning}>{warning}</p>)}
          {result.setup.blockers.map((blocker) => <p className="blocker" key={blocker}>{blocker}</p>)}
          <p className="data-note">Indicators and structure use completed candles. The live ticker is used only for current price location.</p>
        </div>
      )}
    </article>
  );
}

function FilterBar({ value, onChange }: { value: ResultFilter; onChange: (value: ResultFilter) => void }) {
  const filters: Array<{ value: ResultFilter; label: string }> = [
    { value: "ALL", label: "All" },
    { value: "READY", label: "Ready" },
    { value: "WAITING_ENTRY", label: "Waiting" },
    { value: "WATCH", label: "Watch" },
    { value: "DEGRADED_DATA", label: "Degraded" },
    { value: "INVALID", label: "Invalid" },
  ];
  return (
    <div className="filters" aria-label="Filter scan results">
      {filters.map((filter) => (
        <button type="button" key={filter.value} aria-pressed={value === filter.value} onClick={() => onChange(filter.value)}>
          {filter.label}
        </button>
      ))}
    </div>
  );
}

function LoadingState() {
  return (
    <section className="loading" role="status" aria-live="polite">
      <p>Scanning the broad market, then running deep analysis on selected candidates.</p>
      {[0, 1, 2].map((item) => <div className="skeleton-card" key={item} aria-hidden="true" />)}
    </section>
  );
}

export default function Home() {
  const [data, setData] = useState<ScanResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ResultFilter>("ALL");
  const [nextScanAt, setNextScanAt] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runScan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/scan?limit=25", { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((payload as { error?: string }).error ?? `Scan returned HTTP ${response.status}`);
      const scan = payload as ScanResponse;
      setData(scan);
      localStorage.setItem(CACHE_KEY, JSON.stringify(scan));
      setFilter("ALL");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Scan failed. Check the connection and retry.");
    } finally {
      setLoading(false);
      setNextScanAt(Date.now() + AUTO_REFRESH_MS);
    }
  }, []);

  useEffect(() => {
    setData(loadCached());
    runScan();
  }, [runScan]);

  useEffect(() => {
    if (nextScanAt === null) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(runScan, Math.max(0, nextScanAt - Date.now()));
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [nextScanAt, runScan]);

  const visible = data?.results.filter((result) => filter === "ALL" || result.status === filter) ?? [];

  return (
    <main>
      <header className="app-header">
        <div>
          <h1>Crypto Scanner <span>v3.1</span></h1>
          <p>Evidence-based Binance spot scanner</p>
        </div>
        <button className="scan-button" type="button" onClick={runScan} disabled={loading}>
          {loading ? "Scanning" : "Run scan"}
        </button>
      </header>

      {data && !loading && (
        <p className="scan-age" aria-live="polite">Last scan {formatAge(data.scannedAt)}. {data.candidateUniverseCount} symbols checked in market discovery.</p>
      )}

      {error && (
        <section className="error-state" role="alert">
          <p>{error}</p>
          <button type="button" onClick={runScan}>Retry scan</button>
        </section>
      )}

      {loading && <LoadingState />}

      {data && !loading && (
        <>
          <SourceHealthBar health={data.sourceHealth} />
          <ScanSummary data={data} />
          <AnnouncementsPanel announcements={data.announcements ?? []} />
          <FilterBar value={filter} onChange={setFilter} />
          {visible.length > 0 ? (
            <section className="results" aria-label="Scan results">
              {visible.map((result) => <ResultCard key={result.symbol} result={result} />)}
            </section>
          ) : (
            <section className="empty-state">
              <h2>No results match this filter</h2>
              <p>Choose All to review every deep-scan candidate, or run a new scan after market conditions change.</p>
            </section>
          )}
        </>
      )}
    </main>
  );
}
