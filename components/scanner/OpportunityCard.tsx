"use client";

import { useState } from "react";
import type { ScanResult } from "@/lib/scoring";
import { baseAsset, displayDirection, formatAge, formatPrice, formatTime, isPerp, missingEvidence, pct, readable, resultKey, validationText } from "./format";
import { DirectionTag, HoldingTag, MarketTag, Metric, StatusTag, Tag, toneOf } from "./ui";

const ENTRY_STATE: Record<string, string> = { MARKET: "Market entry", LIMIT: "Limit entry", WAIT_FOR_CONFIRMATION: "Wait for confirmation" };

export function entryStateText(result: ScanResult): string {
  if (result.entryTriggered) return "Triggered";
  if (result.entryType === "LIMIT") return "Limit not filled";
  if (result.entryType === "WAIT_FOR_CONFIRMATION") return "Confirmation required";
  return "Not triggered";
}

/** Entry, stop, target and R:R exactly as produced by the engine. */
export function TradePlan({ result }: { result: ScanResult }) {
  const net = result.netRiskRewardT1;
  return (
    <dl className="plan" aria-label="Trade plan">
      <Metric label={`Entry · ${ENTRY_STATE[result.entryType] ?? readable(result.entryType)}`} value={formatPrice(result.entry)} sub={entryStateText(result)} />
      <Metric label={result.stopBasis === "ATR_FALLBACK" ? "Stop (ATR fallback)" : "Stop"} value={formatPrice(result.stopLoss)} tone="neg" />
      <Metric label={result.targetBasis === "ATR_FALLBACK" ? "Target (ATR fallback)" : "Target 1"} value={formatPrice(result.takeProfit1)} tone="pos" />
      <Metric label="R:R gross / net" value={`${Number.isFinite(result.riskRewardT1) ? result.riskRewardT1.toFixed(1) : "n/a"} / ${net !== undefined && Number.isFinite(net) ? net.toFixed(1) : "n/a"}`} tone={net !== undefined && net < 1 ? "warn" : undefined} />
    </dl>
  );
}

/** Evidence families with weight and status; MISSING is shown as missing (never as positive). */
export function EvidencePanel({ result }: { result: ScanResult }) {
  const rows = result.setup.evidenceDetail ?? Object.entries(result.setup.evidenceFamilies).map(([family, score]) => ({ family, score, weight: 0, contribution: 0, status: "OK" as const, note: "" }));
  return (
    <div className="evidence">
      <p className="hint">Score = heuristic rank from these families, not a probability. Evidence = observations below. Confirmation = entry state and blockers.</p>
      <ul className="evidence-list">
        {rows.map((item) => (
          <li key={item.family} className={`evidence-row evidence-${item.status.toLowerCase()}`}>
            <span className="evidence-name">{readable(item.family)}</span>
            {item.status === "MISSING"
              ? <span className="evidence-missing">Missing</span>
              : <span className="evidence-bar" aria-hidden="true"><span style={{ width: `${Math.round(Math.max(0, Math.min(1, item.score)) * 100)}%` }} /></span>}
            <span className="evidence-value">{item.status === "MISSING" ? "—" : Math.round(item.score * 100)}</span>
            <span className="evidence-meta">{item.weight ? `w ${item.weight.toFixed(2)}` : ""}{item.status === "PARTIAL" ? " · partial" : ""}</span>
            {item.note && <span className="evidence-note">{item.note}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DerivativesPanel({ result }: { result: ScanResult }) {
  const d = result.derivatives;
  if (!isPerp(result)) return null;
  if (!d) return <p className="hint">Derivatives context unavailable for this instrument.</p>;
  return (
    <>
      <dl className="metrics metrics-4">
        <Metric label={`Funding${d.fundingIntervalHours ? ` / ${d.fundingIntervalHours}h` : ""}`} value={pct(d.fundingRatePct, 4)} />
        <Metric label="Open interest 24h" value={pct(d.oiChange24hPct, 1)} />
        <Metric label="Mark vs index" value={pct(d.markIndexBasisPct, 3)} />
        <Metric label="Perp vs spot" value={pct(d.spotPerpPremiumPct, 3)} />
      </dl>
      <p className="hint">Funding and open interest are context only; they never create a signal on their own. Source: {readable(d.exchange)}.</p>
      {d.interpretation.map((line) => <p className="detail-line" key={line}>{line}</p>)}
      {d.missing.length > 0 && <p className="detail-line tone-warn">Unavailable: {d.missing.join(", ")}</p>}
    </>
  );
}

export function OpportunityCard({ result, onOpen, defaultExpanded = false }: { result: ScanResult; onOpen?: (key: string) => void; defaultExpanded?: boolean }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const key = resultKey(result);
  const detailId = `card-${key.toLowerCase().replace(/[^a-z0-9]/g, "-")}`;
  const missing = missingEvidence(result);
  const blocker = result.setup.blockers[0];
  const stale = result.signalTime ? Date.now() - result.signalTime > 3 * 3_600_000 : false;
  return (
    <article className={`card card-${result.status.toLowerCase()}`} aria-label={`${baseAsset(result)} ${isPerp(result) ? "perpetual" : "spot"} opportunity`}>
      <header className="card-head">
        <div className="card-title">
          <h3><span className="sym">{baseAsset(result)}</span><span className="quote">/USDT</span></h3>
          <div className="tags">
            <MarketTag result={result} />
            {displayDirection(result) !== "NEUTRAL" && <DirectionTag result={result} />}
            <StatusTag status={result.status} />
            {result.holding && <HoldingTag />}
          </div>
        </div>
        <div className="card-price">
          <span className="num">{formatPrice(result.price)}</span>
          <span className={`num tone-${toneOf(result.priceChangePercent) ?? "neutral"}`}>{pct(result.priceChangePercent)}</span>
        </div>
      </header>
      <p className="card-setup">
        <strong>{readable(result.setup.type)}</strong>{result.setup.experimental ? " · experimental" : ""}
        <span className="score" title="Heuristic quality rank, not a probability">Score {result.setup.qualityScore}<small>/100</small></span>
      </p>
      <TradePlan result={result} />
      {blocker && <p className="card-flag tone-neg">✕ {blocker}</p>}
      {!blocker && missing.length > 0 && <p className="card-flag tone-warn">▲ Missing evidence: {missing.join(", ")}</p>}
      {result.priceValidationStatus !== "VALIDATED" && <p className="card-flag tone-warn">▲ {validationText(result.priceValidationStatus)}</p>}
      <div className="card-foot">
        <span className={stale ? "tone-warn" : undefined}>Signal {result.signalTime ? formatAge(result.signalTime) : "time n/a"}</span>
        <div className="card-actions">
          {onOpen && <button type="button" className="btn-ghost" onClick={() => onOpen(key)}>Details</button>}
          <button type="button" className="btn-ghost" aria-expanded={expanded} aria-controls={detailId} onClick={() => setExpanded((value) => !value)}>{expanded ? "Less" : "Evidence"}</button>
        </div>
      </div>
      {expanded && (
        <div className="card-detail" id={detailId}>
          <dl className="metrics metrics-4">
            <Metric label="Regime" value={readable(result.regime.regime)} />
            <Metric label="BTC context" value={result.marketContext.available === false ? "Unavailable" : readable(result.marketContext.riskMode)} tone={result.marketContext.available === false ? "warn" : undefined} />
            <Metric label="Structure (4h trend)" value={`${readable(result.structureEvent)} · ${result.trend4h}`} />
            <Metric label="Confirmation" value={entryStateText(result)} />
          </dl>
          <EvidencePanel result={result} />
          <DerivativesPanel result={result} />
          {result.costs && <p className="detail-line">Costs {result.costs.roundTripCostPct.toFixed(2)}% round trip. {result.costs.notes.join(". ")}.</p>}
          {result.setup.warnings.map((warning) => <p className="detail-line tone-warn" key={warning}>▲ {warning}</p>)}
          {result.setup.blockers.slice(1).map((item) => <p className="detail-line tone-neg" key={item}>✕ {item}</p>)}
          <p className="detail-line">{result.reason}</p>
          <p className="hint">Completed candles only · signal {formatTime(result.signalTime)} · {readable(result.priceSource)} · research decision support, not an order.</p>
          {result.candidateReasons.length > 0 && <p className="hint">Selected because: {result.candidateReasons.join(", ")}</p>}
          {isPerp(result) && result.alternative && <p className="hint">Opposite side: {readable(result.alternative.direction)} {readable(result.alternative.setup)}, score {result.alternative.qualityScore}.</p>}
          <Tag>{result.signalVersion ?? "signal"}</Tag>
        </div>
      )}
    </article>
  );
}
