"use client";

import { isPerp, pct, resultKey } from "./format";
import type { JsonState } from "./hooks";
import { OpportunityCard } from "./OpportunityCard";
import type { ExtremeResponse, ScanMarket, ScanResponse } from "./types";
import { Metric, Notice, Section, Skeleton, Tag } from "./ui";

export function Holdings({ market, data, extreme, onOpen }: { market: ScanMarket; data: ScanResponse | null; extreme: JsonState<ExtremeResponse>; onOpen: (key: string) => void }) {
  const results = data?.results.filter((result) => result.holding) ?? [];
  const configured = extreme.status === "ok" ? extreme.data.holdings.map((item) => item.symbol) : [];
  const missing = data ? configured.filter((symbol) => !results.some((result) => result.symbol === symbol)) : [];
  return (
    <>
      <p className="hint">Pinned holdings are a configured watchlist (env <code>HOLDINGS</code>). They skip candidate selection only; every validation still applies. No wallet or balance is connected.</p>
      <Section title={`Scanner view · ${market === "combined" ? "spot + perp" : market}`} id="hold-scan">
        {!data && <Skeleton lines={3} />}
        {data && results.length === 0 && <Notice tone="neutral">No pinned holding returned by this scan.</Notice>}
        {missing.length > 0 && <Notice tone="warn">Not in this scan: {missing.join(", ")}. See Diagnostics for failures.</Notice>}
        <div className="cards">{results.map((result) => <OpportunityCard key={resultKey(result)} result={result} onOpen={onOpen} />)}</div>
        {data && results.some((result) => !isPerp(result) && result.instrument?.exchange === "GATE") && <p className="hint">Gate-only spot prices cannot be cross-validated against Binance.</p>}
      </Section>
      <Section title="Daily trend · Extreme rule" id="hold-trend" action={<Tag tone="warn">Unvalidated</Tag>}>
        {extreme.status === "loading" && <Skeleton lines={2} />}
        {extreme.status === "error" && <Notice tone="warn">Daily trend unavailable: {extreme.error}</Notice>}
        {extreme.status === "ok" && (
          <ul className="cards">
            {extreme.data.holdings.map((item) => item.ok ? (
              <li className="card" key={item.symbol}>
                <div className="card-head">
                  <h3><span className="sym">{item.symbol.replace(/USDT$/, "")}</span> <Tag>{item.venue === "GATE" ? "Gate spot daily" : "Binance spot daily"}</Tag></h3>
                  <Tag tone={item.spot.state === "LONG" ? "pos" : "neutral"}>{item.spot.state === "LONG" ? "Hold" : "Cash"}</Tag>
                </div>
                <dl className="metrics metrics-4">
                  <Metric label="Close vs SMA100" value={pct(item.distancePct, 1)} tone={item.distancePct >= 0 ? "pos" : "neg"} sub={`${item.close.toPrecision(5)} vs ${item.sma100.toPrecision(5)}`} />
                  <Metric label="Spot state since" value={item.spot.since} sub={`${item.spot.daysInState} days`} />
                  <Metric label="Perp variant" value={item.perp.state} />
                  <Metric label="In-sample replay (rule vs hold)" value={item.history ? `${pct(item.history.ruleReturn * 100, 0)} vs ${pct(item.history.holdReturn * 100, 0)}` : "Too little history"} sub={item.history ? `MaxDD ${(item.history.ruleMaxDrawdown * 100).toFixed(0)}% vs ${(item.history.holdMaxDrawdown * 100).toFixed(0)}% · ${item.history.days}d` : undefined} />
                </dl>
              </li>
            ) : (
              <li className="card" key={item.symbol}><Notice tone="neg">{item.symbol.replace(/USDT$/, "")}: unavailable — {item.error}. No state shown.</Notice></li>
            ))}
          </ul>
        )}
        <p className="hint">The 100-day rule was selected and validated on BTC only. On these coins it is untested and lost to buy-and-hold in-sample; treat as context.</p>
      </Section>
    </>
  );
}
