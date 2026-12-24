"use client";

import { SCANNER_BACKTESTS, SCANNER_BACKTEST_SIGNAL_VERSION, SCANNER_BACKTEST_VERDICT, SIGNAL_RULES_V61_ROWS, SIGNAL_RULES_V61_VERDICT, SPOT_EDGE_V62_NOTE } from "@/lib/research/scanner-backtest";
import { formatTime, frac, pct } from "./format";
import type { JsonState } from "./hooks";
import type { CarryResponse, ExtremeResponse } from "./types";
import { Metric, Notice, Section, Skeleton, Tag } from "./ui";

const sr = (value: number) => value.toFixed(2);

function ExtremeBlock({ state }: { state: JsonState<ExtremeResponse> }) {
  if (state.status === "loading") return <Skeleton lines={3} />;
  if (state.status === "error") return <Notice tone="neg" role="status">Extreme signal unavailable: {state.error}. No signal is shown without fresh BTC daily data.</Notice>;
  const s = state.data;
  return (
    <>
      <div className="extreme-state">
        <span className="extreme-label">EXTREME</span>
        <Tag tone={s.spot.state === "LONG" ? "pos" : "neutral"}>{s.spot.state === "LONG" ? "Hold BTC" : "Cash"}</Tag>
        <span className="hint">since {s.spot.since} ({s.spot.daysInState}d) · perp variant {s.perp.state}</span>
      </div>
      <dl className="metrics metrics-4">
        <Metric label="BTC daily close" value={s.btcClose.toLocaleString("en-US", { maximumFractionDigits: 0 })} sub={formatTime(s.asOf)} />
        <Metric label="100-day average" value={s.sma100.toLocaleString("en-US", { maximumFractionDigits: 0 })} />
        <Metric label="Distance" value={pct(s.distancePct, 1)} tone={s.distancePct >= 0 ? "pos" : "neg"} />
        <Metric label="Next decision" value={formatTime(s.nextDecision)} />
      </dl>
      <details className="disclosure">
        <summary>Why this strategy ({s.evidence.trials.spot + s.evidence.trials.perp} configurations tested)</summary>
        <div className="disclosure-body">
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Extreme research evidence by period</caption>
              <thead><tr><th scope="col">Strategy</th><th scope="col">Train (in-sample)</th><th scope="col">Validation</th><th scope="col">Holdout (unseen)</th></tr></thead>
              <tbody>
                {s.evidence.rows.map((row) => (
                  <tr key={row.name} className={row.role === "selected" ? "row-strong" : row.role === "rejected" ? "row-dim" : undefined}>
                    <th scope="row">{row.name}</th>
                    {(["TRAIN", "VALIDATION", "HOLDOUT"] as const).map((period) => <td key={period} className="num">{sr(row[period].sharpe)} · {frac(row[period].cagr)} · −{(row[period].maxDrawdown * 100).toFixed(0)}%</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="hint">Cells: Sharpe · CAGR · max drawdown. Periods: train {s.evidence.periods.TRAIN}, validation {s.evidence.periods.VALIDATION}, holdout {s.evidence.periods.HOLDOUT}. {s.evidence.dataset}.</p>
          <ul className="bullets">{s.evidence.notes.map((note) => <li key={note}>{note}</li>)}</ul>
          {s.recentSwitches.length > 0 && <p className="hint">Recent switches: {s.recentSwitches.map((item) => `${item.date} → ${item.state}`).join(", ")}.</p>}
        </div>
      </details>
    </>
  );
}

function CarryBlock({ state }: { state: JsonState<CarryResponse> }) {
  if (state.status === "loading") return <Skeleton lines={3} />;
  if (state.status === "error") return <Notice tone="neg" role="status">Carry monitor unavailable: {state.error}</Notice>;
  const c = state.data;
  const rows = [...c.rows].sort((a, b) => (b.lastDayFunding ?? -Infinity) - (a.lastDayFunding ?? -Infinity));
  const failed = c.rows.filter((row) => !row.ok);
  return (
    <>
      <p className="detail-line">{c.picks.length ? <>Entry rule met: <strong>{c.picks.map((symbol) => symbol.replace(/USDT$/, "")).join(", ")}</strong> (spot long + perp short, equal notional).</> : "No perp meets the entry rule today (funding ≥ 0.09% per day). Carry is idle."}</p>
      <div className="table-wrap">
        <table className="table">
          <caption className="sr-only">Funding by perpetual, last complete UTC day</caption>
          <thead><tr><th scope="col">Perp</th><th scope="col">Last day funding</th><th scope="col">7d avg / day</th><th scope="col">State</th></tr></thead>
          <tbody>
            {rows.filter((row) => row.ok).slice(0, 8).map((row) => (
              <tr key={row.symbol}>
                <th scope="row">{row.symbol.replace(/USDT$/, "")} <span className="hint">{row.source === "GATE" ? "Gate" : "Binance"}</span></th>
                <td className="num">{pct((row.lastDayFunding ?? NaN) * 100, 3)}</td>
                <td className="num">{pct((row.avg7d ?? NaN) * 100, 3)}</td>
                <td>{row.on ? <span title={row.since ? `On since ${row.since}` : undefined}><Tag tone="pos">On</Tag>{row.since && <span className="hint"> {row.since.slice(5)}</span>}</span> : row.stateKnown === false ? <span title="No entry or exit day in the available funding history"><Tag tone="warn">Unknown</Tag></span> : <Tag>Off</Tag>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {failed.length > 0 && <p className="hint tone-warn">Funding unavailable for: {failed.map((row) => row.symbol.replace(/USDT$/, "")).join(", ")}.</p>}
      <details className="disclosure">
        <summary>Evidence and caveats ({c.evidence.trades} trades)</summary>
        <div className="disclosure-body">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Period</th><th scope="col">Sharpe</th><th scope="col">CAGR</th><th scope="col">Max DD</th><th scope="col">Exposure</th></tr></thead>
              <tbody>{c.evidence.rows.map((row) => <tr key={row.period}><th scope="row">{row.period}</th><td className="num">{sr(row.sharpe)}</td><td className="num">{frac(row.cagr)}</td><td className="num">{frac(row.maxDrawdown, 1, false)}</td><td className="num">{frac(row.exposure, 0, false)}</td></tr>)}</tbody>
            </table>
          </div>
          <p className="hint">Holdout at 2× costs: Sharpe {sr(c.evidence.stressHoldout.sharpe)}, CAGR {frac(c.evidence.stressHoldout.cagr)}. {c.evidence.costs}. {c.evidence.dataset}.</p>
          <ul className="bullets">{c.evidence.caveats.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      </details>
    </>
  );
}

export function Research({ extreme, carry }: { extreme: JsonState<ExtremeResponse>; carry: JsonState<CarryResponse> }) {
  return (
    <div className="view-grid">
      <Notice tone="info">Research simulations are separate from live scans. Quality scores are heuristic ranks, not probabilities. Past results do not predict future returns.</Notice>
      <Section title="Extreme · BTC 100-day trend" id="rs-extreme" className="span-2"><ExtremeBlock state={extreme} /></Section>
      <Section title="Funding carry monitor" id="rs-carry" action={<Tag tone="warn">Tiny holdout return</Tag>}><CarryBlock state={carry} /></Section>

      <Section title={`Scanner backtest · signals ${SCANNER_BACKTEST_SIGNAL_VERSION}`} id="rs-backtest" className="span-2">
        <Notice tone="warn">{SCANNER_BACKTEST_VERDICT}</Notice>
        {SCANNER_BACKTESTS.map((bt) => (
          <details className="disclosure" key={bt.market} open={bt.market === "Spot"}>
            <summary>{bt.market} · {bt.exchange} · {bt.trades} trades · net {pct(bt.netPerTradePct, 2)}/trade</summary>
            <div className="disclosure-body">
              <dl className="metrics metrics-4">
                <Metric label="Win rate" value={frac(bt.winRate, 1, false)} sub="Not meaningful without R" />
                <Metric label="Net / trade (95% CI)" value={pct(bt.netPerTradePct, 2)} tone="neg" sub={`[${bt.ci95[0]}, ${bt.ci95[1]}]%`} />
                <Metric label="Gross / trade" value={pct(bt.grossPerTradePct, 3)} />
                <Metric label="Avg net R" value={bt.netR.toFixed(2)} />
                <Metric label="Profit factor" value={bt.profitFactor.toFixed(2)} />
                <Metric label="Max drawdown" value={`${bt.maxDrawdownPct.toFixed(1)}%`} />
                <Metric label="Fill rate" value={frac(bt.fillRate, 1, false)} sub={`Unfilled ${frac(bt.unfilledRate, 1, false)}`} />
                <Metric label="Total return" value={pct(bt.totalReturnPct, 1)} tone="neg" />
              </dl>
              <p className="hint">{bt.period}. {bt.symbols}. Costs: {bt.costs}. {bt.collisionRule}.</p>
              <div className="table-wrap">
                <table className="table">
                  <caption className="sr-only">{bt.market} backtest by split, direction and setup</caption>
                  <thead><tr><th scope="col">Slice</th><th scope="col">Trades</th><th scope="col">Win</th><th scope="col">Net/trade</th></tr></thead>
                  <tbody>
                    {bt.splits.map((row) => <tr key={row.name}><th scope="row">{row.name}{row.name === "Holdout" ? " (out-of-sample)" : ""}</th><td className="num">{row.trades}</td><td className="num">{frac(row.winRate, 0, false)}</td><td className="num">{pct(row.netPerTradePct, 2)}</td></tr>)}
                    {bt.byDirection.map((row) => <tr key={row.name}><th scope="row">{row.name}</th><td className="num">{row.trades}</td><td className="num">{frac(row.winRate, 0, false)}</td><td className="num">{pct(row.netPerTradePct, 2)}</td></tr>)}
                    {bt.bySetup.map((row) => <tr key={row.name}><th scope="row">{row.name}</th><td className="num">{row.trades}</td><td className="num">{frac(row.winRate, 0, false)}</td><td className="num">{pct(row.netPerTradePct, 2)}</td></tr>)}
                  </tbody>
                </table>
              </div>
              <ul className="bullets">{[...bt.stress, ...bt.baselines].map((item) => <li key={item}>{item}</li>)}</ul>
            </div>
          </details>
        ))}
        <p className="hint">Method: docs/research/BACKTEST_METHODOLOGY.md. Candles cannot reconstruct order-book queue position, exact spreads or the historical tradable universe.</p>
      </Section>

      <Section title="Signal rules v6.1 · 4-year test" id="rs-rules" className="span-2">
        <Notice tone="warn">{SIGNAL_RULES_V61_VERDICT}</Notice>
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">v6.0.0 versus adopted v6.1.0 rules, net percent per trade</caption>
            <thead><tr><th scope="col">Rules</th><th scope="col">Trades</th><th scope="col">Net/trade (95% CI)</th><th scope="col">Validation</th><th scope="col">Holdout</th><th scope="col">2× costs</th><th scope="col">LSR share</th></tr></thead>
            <tbody>
              {SIGNAL_RULES_V61_ROWS.map((row) => <tr key={`${row.market}-${row.variant}`}><th scope="row">{row.market} · {row.variant}{row.adopted ? " (live)" : ""}</th><td className="num">{row.trades}</td><td className="num">{pct(row.all, 3)} [{row.ci95[0]}, {row.ci95[1]}]</td><td className="num">{pct(row.validation, 3)}</td><td className="num">{pct(row.holdout, 3)} ({row.holdoutTrades})</td><td className="num">{pct(row.doubleCosts, 3)}</td><td className="num">{frac(row.lsrShare, 0, false)}</td></tr>)}
            </tbody>
          </table>
        </div>
        <p className="hint">Binance 2022-12 → 2026-11, 10 majors (survivorship bias), decisions every 12 h, 1h/4h built from 15m. Protocol: docs/research/SIGNAL_RULES_V61.md.</p>
        <p className="hint">{SPOT_EDGE_V62_NOTE}</p>
      </Section>

      <Section title="Failed experiments" id="rs-failed" className="span-2">
        <p className="hint">Seven fixed-parameter ideas tested on 2018–2026 data with a pre-registered pass rule. Shown so nothing is hidden.</p>
        <ul className="rows">
          {(carry.status === "ok" ? carry.data.failed : []).map((item) => (
            <li key={item.name} className="row static stack"><span className="row-main"><strong>{item.name}</strong><span className="row-sub">{item.reason}</span></span><span className="row-end hint">{item.holdout}</span></li>
          ))}
        </ul>
        {carry.status !== "ok" && <p className="hint">List loads with the carry monitor. Full table: docs/research/NOVEL_STRATEGIES.md.</p>}
      </Section>
    </div>
  );
}
