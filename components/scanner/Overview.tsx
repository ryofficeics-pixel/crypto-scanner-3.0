"use client";

import type { ScanResult } from "@/lib/scoring";
import { formatAge, formatPrice, formatTime, isActionable, isPerp, pct, readable } from "./format";
import type { Health } from "./health";
import type { JsonState } from "./hooks";
import { OpportunityCard } from "./OpportunityCard";
import type { ExtremeResponse, ScanMarket, ScanResponse, View } from "./types";
import { Metric, Notice, Section, Skeleton, Tag } from "./ui";

export function rankOpportunities(results: ScanResult[]): ScanResult[] {
  return results.filter(isActionable).sort((a, b) => (a.status === "READY" ? 0 : 1) - (b.status === "READY" ? 0 : 1) || b.setup.qualityScore - a.setup.qualityScore);
}

const MARKET_TEXT: Record<ScanMarket, string> = { spot: "Spot (long only)", futures: "USDT perpetuals (long/short)", combined: "Spot + perpetuals" };

export function Overview({ market, data, health, extreme, now, onGo, onOpen }: {
  market: ScanMarket; data: ScanResponse | null; health: Health; extreme: JsonState<ExtremeResponse>; now: number; onGo: (view: View) => void; onOpen: (key: string) => void;
}) {
  const btc = data?.marketContext?.btc;
  const top = data ? rankOpportunities(data.results).slice(0, 3) : [];
  const holdings = data?.results.filter((result) => result.holding) ?? [];
  const spotCount = data?.results.filter((result) => !isPerp(result)).length ?? 0;
  const perpCount = data?.results.filter(isPerp).length ?? 0;
  return (
    <div className="view-grid">
      <Section title="Scan status" id="ov-status" className="span-2 compact">
        <div className={`status-line status-${health.level}`} role="status" aria-live="polite">
          <strong>{health.label}</strong>
          <span>{MARKET_TEXT[market]}</span>
          <span className="scan-age">{data ? <>Last scan {formatAge(data.scannedAt, now)} · {(data.durationMs / 1000).toFixed(1)}s</> : "Last scan —"}</span>
        </div>
        <div className="status-actions">
          {health.reasons.length > 0 ? (
            <details className="reasons-toggle">
              <summary>{health.reasons.length} note{health.reasons.length > 1 ? "s" : ""}</summary>
              <ul className="reasons">{health.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
            </details>
          ) : <span className="hint">No issues reported</span>}
          <button type="button" className="link" onClick={() => onGo("diagnostics")}>Diagnostics →</button>
        </div>
      </Section>

      <Section title="Priority opportunities" id="ov-top" className="span-2" action={data && <button type="button" className="link" onClick={() => onGo("opportunities")}>All →</button>}>
        {!data && <div className="card-placeholder"><Skeleton lines={6} /></div>}
        {data && <p className="hint">Ready first, then by score. Score is a heuristic rank, not a probability.</p>}
        {data && top.length === 0 && <Notice tone="neutral">No valid setup right now. Nothing is ready or waiting for entry in this market.</Notice>}
        <div className="cards">{top.map((result) => <OpportunityCard key={`${result.marketType}:${result.symbol}:${result.instrument?.exchange}`} result={result} onOpen={onOpen} />)}</div>
      </Section>

      <Section title="BTC context" id="ov-btc">
        {extreme.status === "loading" && <Skeleton lines={2} />}
        {extreme.status === "error" && <Notice tone="warn">BTC daily trend unavailable: {extreme.error}</Notice>}
        {extreme.status === "ok" && (
          <dl className="metrics">
            <Metric label="BTC daily close" value={formatPrice(extreme.data.btcClose)} sub={formatTime(extreme.data.asOf)} />
            <Metric label="vs 100-day average" value={pct(extreme.data.distancePct, 1)} tone={extreme.data.distancePct >= 0 ? "pos" : "neg"} sub={extreme.data.distancePct >= 0 ? "Above trend" : "Below trend"} />
          </dl>
        )}
        <dl className="metrics">
          <Metric label="Short-term (scan)" value={btc && btc.available !== false ? readable(btc.riskMode) : "Unavailable"} tone={!btc || btc.available === false ? "warn" : btc.riskMode === "RISK_ON" ? "pos" : btc.riskMode === "RISK_OFF" ? "neg" : undefined} sub={btc && btc.available !== false ? `4h ${btc.btcTrend4h} · 1h ${btc.btcTrend1h} · ${btc.btcVolatility} vol` : undefined} />
          <Metric label="Market regime" value={data?.breadth ? readable(data.breadth.regime) : "n/a"} sub={data?.breadth?.regimeReason} />
        </dl>
      </Section>

      <Section title="Market coverage" id="ov-coverage">
        {!data ? <Skeleton lines={2} /> : (
          <dl className="metrics metrics-3">
            <Metric label="Discovery universe" value={`${data.candidateUniverseCount} spot`} sub={data.futuresUniverseCount !== undefined ? `${data.futuresUniverseCount} perps${data.futuresProvider ? ` · ${data.futuresProvider}` : ""}` : undefined} />
            <Metric label="Deep-scanned" value={`${data.successfulScanCount}/${data.deepScanCount}`} sub={market === "combined" ? `${spotCount} spot · ${perpCount} perp` : undefined} />
            <Metric label="Actionable" value={rankOpportunities(data.results).length} sub="Ready or waiting entry" />
            <Metric label="Failed" value={data.failedScanCount} tone={data.failedScanCount > 0 ? "warn" : undefined} />
          </dl>
        )}
      </Section>

      <Section title="Pinned holdings" id="ov-holdings" className="span-2" action={<button type="button" className="link" onClick={() => onGo("holdings")}>Holdings →</button>}>
        {!data ? <Skeleton lines={1} /> : holdings.length === 0 ? <p className="hint">No pinned holding in this scan.</p> : (
          <ul className="rows">
            {holdings.map((result) => (
              <li key={`${result.marketType}:${result.symbol}`}>
                <button type="button" className="row" onClick={() => onOpen(`${result.instrument?.exchange ?? "BINANCE"}:${result.marketType ?? "SPOT"}:${result.symbol}`)}>
                  <span className="row-main"><strong>{result.symbol.replace(/USDT$/, "")}</strong> <Tag tone={isPerp(result) ? "info" : "neutral"}>{isPerp(result) ? "PERP" : "SPOT"}</Tag></span>
                  <span className="row-mid">{readable(result.status)}</span>
                  <span className="row-end num">{formatPrice(result.price)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
