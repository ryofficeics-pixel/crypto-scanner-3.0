"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ScanResult, SetupStatus, SetupType } from "@/lib/scoring";
import type { SourceHealth, SourceState, SourceStatus } from "@/lib/market/types";
import type { ListingAnnouncement } from "@/lib/announcements";
import type { BreadthSnapshot } from "@/lib/analytics/breadth";
import type { MarketContext } from "@/lib/scoring";

type ScanMarket = "spot" | "futures" | "combined";

interface ScanResponse {
  schemaVersion?: number;
  signalVersion?: string;
  market?: ScanMarket;
  scannedAt: string;
  durationMs: number;
  candidateUniverseCount: number;
  futuresUniverseCount?: number;
  deepScanCount: number;
  successfulScanCount: number;
  failedScanCount: number;
  sourceHealth: SourceHealth;
  futuresProvider?: string | null;
  announcements: ListingAnnouncement[];
  breadth?: BreadthSnapshot | null;
  marketContext?: { btc: MarketContext | null; eth: MarketContext | null };
  failures?: string[];
  requestStats?: { total: number };
  results: ScanResult[];
}

type StatusFilter = "ALL" | SetupStatus;
type DirectionFilter = "ALL" | "LONG" | "SHORT" | "NEUTRAL";
const AUTO_REFRESH_MS = 5 * 60 * 1000;
const STALE_AFTER_MS = 10 * 60 * 1000;
const cacheKey = (market: ScanMarket) => `crypto-scanner:v6:${market}:last-scan`;

function formatPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  if (value >= 1_000) return value.toFixed(0);
  if (value >= 1) return value.toFixed(3);
  if (value >= 0.01) return value.toFixed(4);
  return value.toPrecision(4);
}

function pct(value: number | null | undefined, digits = 2, signed = true): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  return `${signed && value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function formatAge(iso: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1_000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3_600)}h ago`;
}

function formatTime(epochOrIso: number | string | undefined): string {
  if (epochOrIso === undefined) return "n/a";
  const date = new Date(epochOrIso);
  return `${date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
}

function readable(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function loadCached(market: ScanMarket): ScanResponse | null {
  try {
    const raw = localStorage.getItem(cacheKey(market));
    return raw ? JSON.parse(raw) as ScanResponse : null;
  } catch {
    return null;
  }
}

function resultKey(result: ScanResult): string {
  return `${result.instrument?.exchange ?? "BINANCE"}:${result.marketType ?? "SPOT"}:${result.symbol}`;
}

function SourceBadge({ name, status }: { name: string; status?: SourceStatus }) {
  if (!status) return null;
  const state: SourceState = status.state;
  return <span className={`source source-${state}`}>{name}: {state.replace("_", " ")}{status.detail && <small>{status.detail}</small>}</span>;
}

function SourceHealthBar({ health }: { health: SourceHealth }) {
  return (
    <section className="source-bar" aria-label="Market data source health">
      <SourceBadge name="Binance spot" status={health.binanceSpot} />
      <SourceBadge name="Perpetuals" status={health.futures} />
      <SourceBadge name="Binance USD-M" status={health.binanceFutures} />
      <SourceBadge name="Gate spot" status={health.gateSpot} />
      <SourceBadge name="Spot metadata" status={health.spotInstruments} />
      <SourceBadge name="Listings" status={health.announcements} />
    </section>
  );
}

function MarketState({ data }: { data: ScanResponse }) {
  const breadth = data.breadth;
  const btc = data.marketContext?.btc;
  const eth = data.marketContext?.eth;
  return (
    <section className="panel market-state" aria-labelledby="market-state-heading">
      <h2 id="market-state-heading">Market state: <span className={`regime regime-${(breadth?.regime ?? "UNKNOWN").toLowerCase()}`}>{readable(breadth?.regime ?? "UNKNOWN")}</span></h2>
      {breadth && <p className="muted-line">{breadth.regimeReason}</p>}
      <dl className="stat-grid">
        <div><dt>BTC</dt><dd>{btc && btc.available !== false ? `${readable(btc.riskMode)} · 4h ${btc.btcTrend4h} · ${btc.btcVolatility} vol` : "unavailable"}</dd></div>
        <div><dt>ETH</dt><dd>{eth && eth.available !== false ? `4h ${eth.btcTrend4h} · ${eth.btcVolatility} vol` : "unavailable"}</dd></div>
        {breadth && <>
          <div><dt>Advancers / decliners</dt><dd>{breadth.universe.advancers} / {breadth.universe.decliners}</dd></div>
          <div><dt>Median 24h</dt><dd>{pct(breadth.universe.median24hChangePct)}</dd></div>
          <div><dt>Sample above 4h EMA 20/50/200</dt><dd>{[breadth.sample.pctAboveEma20, breadth.sample.pctAboveEma50, breadth.sample.pctAboveEma200].map((value) => (value === null ? "n/a" : `${value.toFixed(0)}%`)).join(" / ")}</dd></div>
          <div><dt>24h dispersion</dt><dd>{breadth.universe.dispersion24hPct === null ? "n/a" : `${breadth.universe.dispersion24hPct.toFixed(1)}pp`}</dd></div>
        </>}
      </dl>
      {breadth && <p className="data-note">EMA breadth uses the {breadth.sample.sampleSize} deep-scanned instruments, which are pre-selected and therefore biased.</p>}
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
      <span><strong>{(data.durationMs / 1_000).toFixed(1)}s</strong> runtime{data.requestStats ? ` · ${data.requestStats.total} req` : ""}</span>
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

function DirectionBadge({ result }: { result: ScanResult }) {
  const direction = result.direction ?? (result.setup.direction === "LONG" ? "LONG" : "NEUTRAL");
  const label = direction === "NEUTRAL" ? "Watch" : direction === "LONG" ? "Long" : "Short";
  return <span className={`direction direction-${direction.toLowerCase()}`}>{label}</span>;
}

function MarketBadge({ result }: { result: ScanResult }) {
  const perp = result.marketType === "USDT_PERPETUAL";
  const venue = result.instrument?.exchange;
  return <span className={`market-badge ${perp ? "market-perp" : "market-spot"}`}>{perp ? `Perp · ${readable(venue ?? "")}` : venue === "GATE" ? "Spot · Gate" : "Spot"}</span>;
}

function ResultCard({ result }: { result: ScanResult }) {
  const [expanded, setExpanded] = useState(false);
  const entryState = result.entryTriggered ? "Triggered" : result.entryType === "LIMIT" ? "Not triggered" : "Confirmation required";
  const detailId = `evidence-${resultKey(result).toLowerCase().replace(/[^a-z0-9]/g, "-")}`;
  const base = result.instrument?.baseAsset ?? result.symbol.replace("USDT", "");
  const derivatives = result.derivatives;
  const rs = result.relativeStrength;

  return (
    <article className="result-card">
      <div className="result-summary">
        <div className="result-heading">
          <div>
            <div className="symbol-line">
              <strong>{base}</strong><span>/USDT</span>
              <MarketBadge result={result} />
              <DirectionBadge result={result} />
              {result.holding && <span className="market-badge holding-badge">Holding</span>}
              <span className={`status status-${result.status.toLowerCase()}`}>{readable(result.status)}</span>
            </div>
            <h2>{readable(result.setup.type)}{result.setup.experimental ? " (experimental)" : ""}</h2>
            <p>Score {result.setup.qualityScore}/100 (heuristic rank, not a probability) · 4h {result.trend4h} · {result.regime.regime.replace("_", " ")}</p>
          </div>
          <div className="market-price">
            <strong>${formatPrice(result.price)}</strong>
            <span className={result.priceChangePercent >= 0 ? "positive" : "negative"}>{pct(result.priceChangePercent)}</span>
          </div>
        </div>

        <dl className="trade-plan">
          <div><dt>Entry</dt><dd>{readable(result.entryType)} ${formatPrice(result.entry)}<small>{entryState}</small></dd></div>
          <div><dt>{result.stopBasis === "ATR_FALLBACK" ? "Stop (ATR fallback)" : "Stop"}</dt><dd>${formatPrice(result.stopLoss)}</dd></div>
          <div><dt>{result.targetBasis === "ATR_FALLBACK" ? "Target (ATR fallback)" : "Target"}</dt><dd>${formatPrice(result.takeProfit1)}</dd></div>
          <div><dt>R:R gross / net</dt><dd>{result.riskRewardT1.toFixed(1)}R / {result.netRiskRewardT1 !== undefined ? `${result.netRiskRewardT1.toFixed(1)}R` : "n/a"}</dd></div>
        </dl>
        {result.setup.blockers.length > 0 && <p className="blocker card-line">{result.setup.blockers[0]}</p>}
      </div>

      <div className="card-meta">
        <span>Signal {formatTime(result.signalTime)} · price {readable(result.priceValidationStatus)}</span>
        <button className="evidence-toggle" type="button" onClick={() => setExpanded((current) => !current)} aria-expanded={expanded} aria-controls={detailId}>
          {expanded ? "Hide evidence" : "Show evidence"}
        </button>
      </div>

      {expanded && (
        <div className="result-detail" id={detailId}>
          <h3>Evidence families</h3>
          {result.setup.scoreExplanation && <p>{result.setup.scoreExplanation}</p>}
          <table className="evidence-table">
            <thead><tr><th scope="col">Family</th><th scope="col">Value</th><th scope="col">Weight</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {(result.setup.evidenceDetail ?? Object.entries(result.setup.evidenceFamilies).map(([family, score]) => ({ family, score, weight: 0, status: "OK", note: "" }))).map((item) => (
                <tr key={item.family} title={item.note}>
                  <th scope="row">{readable(item.family)}</th>
                  <td>{Math.round(item.score * 100)}</td>
                  <td>{item.weight ? item.weight.toFixed(2) : "-"}</td>
                  <td className={item.status === "MISSING" ? "warning" : ""}>{item.status.toLowerCase()}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {derivatives && (
            <>
              <h3>Derivatives context ({readable(derivatives.exchange)})</h3>
              <dl className="stat-grid">
                <div><dt>Funding</dt><dd>{pct(derivatives.fundingRatePct, 4)}{derivatives.fundingIntervalHours ? ` / ${derivatives.fundingIntervalHours}h` : ""}</dd></div>
                <div><dt>OI 24h</dt><dd>{pct(derivatives.oiChange24hPct, 1)}</dd></div>
                <div><dt>Mark vs index</dt><dd>{pct(derivatives.markIndexBasisPct, 3)}</dd></div>
                <div><dt>Perp vs spot</dt><dd>{pct(derivatives.spotPerpPremiumPct, 3)}</dd></div>
              </dl>
              {derivatives.interpretation.map((line) => <p key={line}>{line}</p>)}
              {derivatives.missing.length > 0 && <p className="warning">Unavailable: {derivatives.missing.join(", ")}</p>}
            </>
          )}

          {rs && (
            <>
              <h3>Relative strength and volatility</h3>
              <dl className="stat-grid">
                <div><dt>24h / 7d</dt><dd>{pct(rs.returns.h24, 1)} / {pct(rs.returns.d7, 1)}</dd></div>
                <div><dt>vs BTC 24h</dt><dd>{rs.vsBenchmark ? pct(rs.vsBenchmark.h24, 1) : "not aligned"}</dd></div>
                <div><dt>ATR % (1h)</dt><dd>{pct(result.volatility?.natrPct, 2, false)}</dd></div>
                <div><dt>Liquidity tier</dt><dd>{result.volatility ? `${readable(result.volatility.liquidityTier)} (24h volume)` : "n/a"}</dd></div>
              </dl>
            </>
          )}

          {result.costs && <p>Costs: {result.costs.roundTripCostPct.toFixed(2)}% round trip. {result.costs.notes.join(". ")}.</p>}
          {result.alternative && <p>Opposite direction: {readable(result.alternative.direction)} {readable(result.alternative.setup)}, score {result.alternative.qualityScore}, tier {result.alternative.tier}.</p>}
          {result.candidateReasons.length > 0 && <p><strong>Selected because:</strong> {result.candidateReasons.join(", ")}</p>}
          <p>{result.reason}</p>
          {result.setup.warnings.map((warning) => <p className="warning" key={warning}>{warning}</p>)}
          {result.setup.blockers.map((blocker) => <p className="blocker" key={blocker}>{blocker}</p>)}
          <p className="data-note">Completed candles only. Research decision support, not an order or financial advice. Lifecycle: {readable(result.lifecycle ?? "candidate")} (not persisted).</p>
        </div>
      )}
    </article>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void }) {
  return (
    <div className="filters" role="group" aria-label={label}>
      {options.map((option) => (
        <button type="button" key={option.value} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>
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

interface ExtremeStats { sharpe: number; cagr: number; maxDrawdown: number }
interface ExtremeResponse {
  version: string; asOf: string; btcClose: number; sma100: number; distancePct: number;
  spot: { state: string; since: string; daysInState: number };
  perp: { state: string; since: string; daysInState: number };
  recentSwitches: Array<{ date: string; state: string }>;
  nextDecision: string;
  holdings?: Array<
    | { symbol: string; ok: true; venue: string; asOf: string; close: number; sma100: number; distancePct: number; spot: { state: string; since: string; daysInState: number }; perp: { state: string; since: string; daysInState: number }; history: { days: number; from: string; ruleReturn: number; ruleMaxDrawdown: number; holdReturn: number; holdMaxDrawdown: number; tradeCost: number } | null }
    | { symbol: string; ok: false; error: string }
  >;
  evidence: { dataset: string; trials: { spot: number; perp: number }; periods: Record<"TRAIN" | "VALIDATION" | "HOLDOUT", string>; rows: Array<{ name: string; role: string } & Record<"TRAIN" | "VALIDATION" | "HOLDOUT", ExtremeStats>>; notes: string[] };
}

function ExtremePanel() {
  const [signal, setSignal] = useState<ExtremeResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/extreme", { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error((payload as { error?: string }).error ?? `HTTP ${response.status}`);
        setSignal(payload as ExtremeResponse);
      })
      .catch((cause) => { if (!abort.signal.aborted) setFailure(cause instanceof Error ? cause.message : "unavailable"); });
    return () => abort.abort();
  }, []);
  const pct = (value: number) => `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;
  return (
    <section className="panel extreme-panel" aria-labelledby="extreme-heading">
      <div className="extreme-head">
        <h2 id="extreme-heading"><span className="extreme-label">EXTREME</span> BTC 100-day trend</h2>
        {signal && <span className={`extreme-state extreme-${signal.spot.state.toLowerCase()}`}>{signal.spot.state === "LONG" ? "Hold BTC" : "Cash"}</span>}
      </div>
      {failure && <p className="error-state" role="status">Extreme signal unavailable: {failure}. No signal is shown without fresh BTC daily data.</p>}
      {!signal && !failure && <p role="status">Loading daily BTC data…</p>}
      {signal && (
        <>
          <p>
            Daily close {formatTime(signal.asOf)}: BTC {signal.btcClose.toLocaleString("en-US", { maximumFractionDigits: 0 })} vs 100-day average {signal.sma100.toLocaleString("en-US", { maximumFractionDigits: 0 })} ({signal.distancePct >= 0 ? "+" : ""}{signal.distancePct.toFixed(1)}%).
            {" "}Spot rule: <strong>{signal.spot.state}</strong> since {signal.spot.since} ({signal.spot.daysInState} days).
            {" "}Aggressive perp variant: <strong>{signal.perp.state}</strong> since {signal.perp.since}.
            {" "}Next decision at {formatTime(signal.nextDecision)}.
          </p>
          {signal.holdings && signal.holdings.length > 0 && (
            <div className="extreme-holdings" aria-label="Holdings under the Extreme rule">
              <h3>Your holdings · same 100-day rule <span className="unvalidated-badge">Unvalidated</span></h3>
              <div className="table-scroll">
                <table className="evidence-table">
                  <thead><tr><th>Holding</th><th>Spot rule</th><th>Perp variant</th><th>Close vs SMA100</th><th>In-sample replay: rule vs hold (MaxDD)</th></tr></thead>
                  <tbody>
                    {signal.holdings.map((item) => item.ok ? (
                      <tr key={item.symbol}>
                        <td>{item.symbol.replace(/USDT$/, "")} <span className="muted">· {item.venue === "GATE" ? "Gate spot" : "Binance spot"}</span></td>
                        <td><strong>{item.spot.state === "LONG" ? "Hold" : "Cash"}</strong> since {item.spot.since} ({item.spot.daysInState}d)</td>
                        <td>{item.perp.state}</td>
                        <td>{item.close.toPrecision(5)} vs {item.sma100.toPrecision(5)} ({item.distancePct >= 0 ? "+" : ""}{item.distancePct.toFixed(1)}%)</td>
                        <td>{item.history ? `${pct(item.history.ruleReturn)} (−${(item.history.ruleMaxDrawdown * 100).toFixed(0)}%) vs ${pct(item.history.holdReturn)} (−${(item.history.holdMaxDrawdown * 100).toFixed(0)}%), ${item.history.days}d from ${item.history.from}` : "Too little history"}</td>
                      </tr>
                    ) : (
                      <tr key={item.symbol}><td>{item.symbol.replace(/USDT$/, "")}</td><td colSpan={4} className="error-state">Unavailable: {item.error}. No state shown.</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="muted">The rule was selected and validated on BTC only. On these coins it is untested: short, thin histories; replay is in-sample with venue fee + slippage per side and is not evidence of future results.</p>
            </div>
          )}
          <details>
            <summary>Why this strategy (research evidence, {signal.evidence.trials.spot + signal.evidence.trials.perp} configurations tested)</summary>
            <div className="table-scroll">
              <table className="evidence-table">
                <thead><tr><th>Strategy</th><th>Train Sharpe / CAGR / MaxDD</th><th>Validation</th><th>Holdout (unseen)</th></tr></thead>
                <tbody>
                  {signal.evidence.rows.map((row) => (
                    <tr key={row.name} className={`extreme-row-${row.role}`}>
                      <td>{row.name}</td>
                      {(["TRAIN", "VALIDATION", "HOLDOUT"] as const).map((period) => <td key={period}>{row[period].sharpe.toFixed(2)} / {pct(row[period].cagr)} / −{(row[period].maxDrawdown * 100).toFixed(0)}%</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">Periods: train {signal.evidence.periods.TRAIN}, validation {signal.evidence.periods.VALIDATION}, holdout {signal.evidence.periods.HOLDOUT}. {signal.evidence.dataset}.</p>
            <ul>{signal.evidence.notes.map((note) => <li key={note}>{note}</li>)}</ul>
            {signal.recentSwitches.length > 0 && <p className="muted">Recent switches: {signal.recentSwitches.map((item) => `${item.date} → ${item.state}`).join(", ")}.</p>}
          </details>
          <p className="muted">Research decision support, not financial advice. Not an order instruction.</p>
        </>
      )}
    </section>
  );
}

export default function Home() {
  const [market, setMarket] = useState<ScanMarket>("spot");
  const [data, setData] = useState<ScanResponse | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [direction, setDirection] = useState<DirectionFilter>("ALL");
  const [setup, setSetup] = useState<"ALL" | SetupType>("ALL");
  const [minScore, setMinScore] = useState(0);
  const [validatedOnly, setValidatedOnly] = useState(false);
  const [holdingsOnly, setHoldingsOnly] = useState(false);
  const [nextScanAt, setNextScanAt] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controller = useRef<AbortController | null>(null);

  const runScan = useCallback(async (target: ScanMarket) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/scan?market=${target}`, { cache: "no-store", signal: abort.signal });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error((payload as { error?: string }).error ?? `Scan returned HTTP ${response.status}`);
      const scan = payload as ScanResponse;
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
    const cached = loadCached(market);
    setData(cached);
    setFromCache(cached !== null);
    runScan(market);
  }, [market, runScan]);

  useEffect(() => {
    if (nextScanAt === null) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => runScan(market), Math.max(0, nextScanAt - Date.now()));
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [nextScanAt, runScan, market]);

  const setups = useMemo(() => [...new Set(data?.results.map((result) => result.setup.type) ?? [])].sort(), [data]);
  const visible = (data?.results ?? []).filter((result) =>
    (status === "ALL" || result.status === status)
    && (direction === "ALL" || (result.direction ?? "NEUTRAL") === direction)
    && (setup === "ALL" || result.setup.type === setup)
    && result.setup.qualityScore >= minScore
    && (!validatedOnly || result.priceValidationStatus === "VALIDATED")
    && (!holdingsOnly || result.holding === true));
  const stale = data ? Date.now() - new Date(data.scannedAt).getTime() > STALE_AFTER_MS : false;

  return (
    <main>
      <header className="app-header">
        <div>
          <h1>Crypto Scanner <span>4.2</span></h1>
          <p>Evidence-based spot and perpetual research scanner{data?.signalVersion ? ` · signals ${data.signalVersion}` : ""}</p>
        </div>
        <button className="scan-button" type="button" onClick={() => runScan(market)} disabled={loading}>
          {loading ? "Scanning" : "Run scan"}
        </button>
      </header>

      <ExtremePanel />

      <Segmented<ScanMarket> label="Market" value={market} onChange={(value) => { setMarket(value); setDirection("ALL"); setSetup("ALL"); }} options={[
        { value: "spot", label: "Spot" }, { value: "futures", label: "Perpetuals" }, { value: "combined", label: "Combined" },
      ]} />

      {data && (
        <p className={`scan-age${stale || fromCache ? " warning" : ""}`} aria-live="polite">
          {fromCache && loading ? "Showing cached scan while refreshing. " : ""}
          {stale ? "Stale data: " : ""}Last scan {formatAge(data.scannedAt)} ({formatTime(data.scannedAt)}). {data.candidateUniverseCount} spot / {data.futuresUniverseCount ?? 0} perpetual instruments in discovery{data.futuresProvider ? ` · perps from ${data.futuresProvider}` : ""}.
        </p>
      )}

      {error && (
        <section className="error-state" role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => runScan(market)}>Retry scan</button>
        </section>
      )}

      {loading && !data && <LoadingState />}

      {data && (
        <>
          <SourceHealthBar health={data.sourceHealth} />
          <MarketState data={data} />
          <ScanSummary data={data} />
          <AnnouncementsPanel announcements={data.announcements ?? []} />
          <section className="filter-panel" aria-label="Filter scan results">
            <Segmented<StatusFilter> label="Status" value={status} onChange={setStatus} options={[
              { value: "ALL", label: "All" }, { value: "READY", label: "Ready" }, { value: "WAITING_ENTRY", label: "Waiting" },
              { value: "WATCH", label: "Watch" }, { value: "DEGRADED_DATA", label: "Degraded" }, { value: "INVALID", label: "Invalid" },
            ]} />
            <Segmented<DirectionFilter> label="Direction" value={direction} onChange={setDirection} options={[
              { value: "ALL", label: "Any direction" }, { value: "LONG", label: "Long" }, ...(market === "spot" ? [] : [{ value: "SHORT" as const, label: "Short" }]), { value: "NEUTRAL", label: "No direction" },
            ]} />
            <div className="select-row">
              <label>Setup
                <select value={setup} onChange={(event) => setSetup(event.target.value as "ALL" | SetupType)}>
                  <option value="ALL">All setups</option>
                  {setups.map((item) => <option key={item} value={item}>{readable(item)}</option>)}
                </select>
              </label>
              <label>Minimum score
                <select value={minScore} onChange={(event) => setMinScore(Number(event.target.value))}>
                  {[0, 49, 55, 68, 80].map((value) => <option key={value} value={value}>{value === 0 ? "Any" : `${value}+`}</option>)}
                </select>
              </label>
              <label className="checkbox"><input type="checkbox" checked={validatedOnly} onChange={(event) => setValidatedOnly(event.target.checked)} /> Validated price only</label>
              <label className="checkbox"><input type="checkbox" checked={holdingsOnly} onChange={(event) => setHoldingsOnly(event.target.checked)} /> Holdings only</label>
            </div>
          </section>
          {visible.length > 0 ? (
            <section className="results" aria-label="Scan results">
              {visible.map((result) => <ResultCard key={resultKey(result)} result={result} />)}
            </section>
          ) : (
            <section className="empty-state">
              <h2>No results match these filters</h2>
              <p>Reset filters to review every deep-scan candidate, or run a new scan after market conditions change.</p>
            </section>
          )}
          {data.failures && data.failures.length > 0 && (
            <details className="panel failures">
              <summary>{data.failures.length} instrument scans failed</summary>
              <ul>{data.failures.map((item) => <li key={item}>{item}</li>)}</ul>
            </details>
          )}
          <section className="panel research-note" aria-labelledby="research-heading">
            <h2 id="research-heading">Research results</h2>
            <p>Backtests run offline (<code>npm run backtest</code>) and are reported separately from live scans in <code>research/artifacts</code> and <code>docs/research/BACKTEST_METHODOLOGY.md</code>. Live scores have not been shown to predict returns.</p>
          </section>
        </>
      )}
    </main>
  );
}
