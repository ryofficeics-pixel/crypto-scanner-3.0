"use client";

import { useMemo, useState } from "react";
import type { ScanResult, SetupStatus, SetupType } from "@/lib/scoring";
import { baseAsset, compact, displayDirection, isPerp, missingEvidence, pct, readable, resultKey } from "./format";
import { useDebounced } from "./hooks";
import type { ScanMarket, ScanResponse } from "./types";
import { DirectionTag, HoldingTag, Notice, Segmented, Skeleton, StatusTag, Tag, toneOf } from "./ui";

type SortKey = "quality" | "liquidity" | "volume" | "rr" | "change";
type Direction = "ALL" | "LONG" | "SHORT" | "NEUTRAL";
type MarketFilter = "ALL" | "SPOT" | "PERP";
type StatusFilter = "ALL" | SetupStatus;
type EvidenceFilter = "ALL" | "COMPLETE" | "VALIDATED" | "HOLDINGS";

const TIER_RANK: Record<string, number> = { HIGH: 3, MEDIUM: 2, LOW: 1, THIN: 0 };
const DEFAULTS = { query: "", direction: "ALL" as Direction, marketFilter: "ALL" as MarketFilter, status: "ALL" as StatusFilter, setup: "ALL" as "ALL" | SetupType, evidence: "ALL" as EvidenceFilter, sort: "quality" as SortKey };

function sortValue(result: ScanResult, key: SortKey): number {
  if (key === "quality") return result.setup.qualityScore;
  if (key === "volume") return result.quoteVolume;
  if (key === "liquidity") return (TIER_RANK[result.volatility?.liquidityTier ?? ""] ?? -1) * 1e15 + result.quoteVolume;
  if (key === "rr") return Number.isFinite(result.netRiskRewardT1 ?? NaN) ? result.netRiskRewardT1! : Number.isFinite(result.riskRewardT1) ? result.riskRewardT1 : -Infinity;
  return result.priceChangePercent;
}

export function Scanner({ market, data, onOpen }: { market: ScanMarket; data: ScanResponse | null; onOpen: (key: string) => void }) {
  const [f, setF] = useState(DEFAULTS);
  const query = useDebounced(f.query.trim().toUpperCase(), 150);
  const set = <K extends keyof typeof DEFAULTS>(key: K, value: (typeof DEFAULTS)[K]) => setF((current) => ({ ...current, [key]: value }));
  const setups = useMemo(() => [...new Set(data?.results.map((result) => result.setup.type) ?? [])].sort(), [data]);
  const rows = useMemo(() => {
    if (!data) return [];
    return data.results.filter((result) =>
      (!query || result.symbol.includes(query) || baseAsset(result).includes(query) || (result.instrument?.nativeSymbol ?? "").toUpperCase().includes(query))
      && (f.direction === "ALL" || displayDirection(result) === f.direction)
      && (f.marketFilter === "ALL" || (f.marketFilter === "PERP") === isPerp(result))
      && (f.status === "ALL" || result.status === f.status)
      && (f.setup === "ALL" || result.setup.type === f.setup)
      && (f.evidence === "ALL" || (f.evidence === "COMPLETE" && missingEvidence(result).length === 0) || (f.evidence === "VALIDATED" && result.priceValidationStatus === "VALIDATED") || (f.evidence === "HOLDINGS" && result.holding === true)),
    ).sort((a, b) => sortValue(b, f.sort) - sortValue(a, f.sort) || a.symbol.localeCompare(b.symbol));
  }, [data, query, f]);
  const changed = JSON.stringify(f) !== JSON.stringify(DEFAULTS);
  const activeAdvanced = [f.status !== "ALL", f.setup !== "ALL", f.evidence !== "ALL", f.sort !== "quality"].filter(Boolean).length;

  if (!data) return <Skeleton lines={8} />;
  return (
    <>
      <div className="filters" role="search" aria-label="Filter and sort scan results">
        <label className="field search">
          <span className="sr-only">Search symbol</span>
          <input type="search" inputMode="search" autoComplete="off" placeholder="Search symbol (e.g. BTC)" value={f.query} onChange={(event) => set("query", event.target.value)} />
        </label>
        <Segmented<Direction> label="Direction" value={f.direction} onChange={(value) => set("direction", value)} options={[
          { value: "ALL", label: "All" }, { value: "LONG", label: "Long" }, ...(market === "spot" ? [] : [{ value: "SHORT" as const, label: "Short" }]), { value: "NEUTRAL", label: "Watch" },
        ]} />
        {market === "combined" && <Segmented<MarketFilter> label="Market type" value={f.marketFilter} onChange={(value) => set("marketFilter", value)} options={[{ value: "ALL", label: "Both" }, { value: "SPOT", label: "Spot" }, { value: "PERP", label: "Perp" }]} />}
        <details className="filter-more">
          <summary>Status, setup, evidence and sort{activeAdvanced > 0 ? ` · ${activeAdvanced} active` : ""}</summary>
        <div className="field-row">
          <label className="field"><span>Status</span>
            <select value={f.status} onChange={(event) => set("status", event.target.value as StatusFilter)}>
              <option value="ALL">All statuses</option><option value="READY">Ready</option><option value="WAITING_ENTRY">Waiting entry</option><option value="WATCH">Watch</option><option value="DEGRADED_DATA">Degraded data</option><option value="INVALID">Invalid</option>
            </select>
          </label>
          <label className="field"><span>Setup</span>
            <select value={f.setup} onChange={(event) => set("setup", event.target.value as "ALL" | SetupType)}>
              <option value="ALL">All setups</option>
              {setups.map((item) => <option key={item} value={item}>{readable(item)}</option>)}
            </select>
          </label>
          <label className="field"><span>Evidence</span>
            <select value={f.evidence} onChange={(event) => set("evidence", event.target.value as EvidenceFilter)}>
              <option value="ALL">Any</option><option value="COMPLETE">No missing evidence</option><option value="VALIDATED">Validated price only</option><option value="HOLDINGS">Pinned holdings only</option>
            </select>
          </label>
          <label className="field"><span>Sort by</span>
            <select value={f.sort} onChange={(event) => set("sort", event.target.value as SortKey)}>
              <option value="quality">Quality score</option><option value="liquidity">Liquidity tier</option><option value="volume">24h volume</option><option value="rr">Net R:R</option><option value="change">24h change</option>
            </select>
          </label>
        </div>
        </details>
        <div className="filter-foot">
          <span className="hint" aria-live="polite">{rows.length} of {data.results.length} results</span>
          {changed && <button type="button" className="btn-ghost" onClick={() => setF(DEFAULTS)}>Reset filters</button>}
        </div>
      </div>
      {rows.length === 0 ? (
        <Notice tone="neutral">No results match these filters. {changed ? "Reset filters to see every deep-scanned instrument." : "The scan returned no deep-scanned instruments."}</Notice>
      ) : (
        <ul className="rows scan-rows" aria-label="Scan results">
          {rows.map((result) => {
            const rr = result.netRiskRewardT1 ?? result.riskRewardT1;
            return (
              <li key={resultKey(result)}>
                <button type="button" className="row" onClick={() => onOpen(resultKey(result))} aria-label={`${baseAsset(result)} ${isPerp(result) ? "perpetual" : "spot"}, ${readable(result.status)}, score ${result.setup.qualityScore}. Open details`}>
                  <span className="row-main">
                    <strong>{baseAsset(result)}</strong>
                    <span className="tags">
                      <Tag tone={isPerp(result) ? "info" : "neutral"}>{isPerp(result) ? "PERP" : "SPOT"}</Tag>
                      {displayDirection(result) !== "NEUTRAL" && <DirectionTag result={result} />}
                      {result.holding && <HoldingTag />}
                    </span>
                    <span className="row-sub">{readable(result.setup.type)} · <StatusTag status={result.status} /></span>
                  </span>
                  <span className="row-stats">
                    <span className="num" title="Quality score (heuristic, not a probability)">{result.setup.qualityScore}</span>
                    <span className="num hint">{Number.isFinite(rr) ? `${rr.toFixed(1)}R` : "n/a"}</span>
                  </span>
                  <span className="row-end">
                    <span className={`num tone-${toneOf(result.priceChangePercent) ?? "neutral"}`}>{pct(result.priceChangePercent, 1)}</span>
                    <span className="num hint">${compact(result.quoteVolume)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
