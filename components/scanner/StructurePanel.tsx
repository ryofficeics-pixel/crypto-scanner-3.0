"use client";

import type { ScanResult } from "@/lib/scoring";
import { formatPrice, formatTime } from "./format";
import { Metric, Notice, Tag } from "./ui";

type Structure = NonNullable<ScanResult["structure"]>;

const EVENT_TEXT: Record<Structure["event"], string> = {
  BOS_BULLISH: "Break of structure ▲",
  BOS_BEARISH: "Break of structure ▼",
  CHOCH_BULLISH: "Change of character ▲",
  CHOCH_BEARISH: "Change of character ▼",
  NONE: "No confirmed break",
};
const eventTone = (event: Structure["event"]) => (event.includes("BULLISH") ? "pos" : event.includes("BEARISH") ? "neg" : undefined);
const trendTone = (trend: Structure["trend"]) => (trend === "up" ? "pos" : trend === "down" ? "neg" : undefined);
const SIDE_TEXT = { buy_side: "Buy-side · from swing highs", sell_side: "Sell-side · from swing lows" } as const;

function poolState(pool: Structure["liquidity"][number]) {
  if (pool.reclaimed) return <Tag tone="info">Swept + reclaimed {formatTime(pool.reclaimedTime)}</Tag>;
  if (pool.swept) return <Tag tone="warn">Swept {formatTime(pool.sweptTime)}</Tag>;
  return <Tag>Untouched</Tag>;
}

/** Shows the 4h structure the engine evaluated. Display only: nothing here is recomputed client-side. */
export function StructurePanel({ result, compact = false }: { result: ScanResult; compact?: boolean }) {
  const structure = result.structure;
  if (!structure) return <Notice tone="neutral">Structure detail not returned for this result.</Notice>;
  const nearest = (side: "above" | "below") => {
    const pools = structure.liquidity.filter((pool) => (side === "above" ? pool.level >= result.price : pool.level < result.price));
    return side === "above" ? pools[0] : pools.at(-1);
  };

  const summary = (
    <dl className="metrics metrics-4">
      <Metric label="4h trend (confirmed pivots)" value={structure.trend === "range" ? "Range" : structure.trend === "up" ? "Up" : "Down"} tone={trendTone(structure.trend)} />
      <Metric label="Latest break" value={EVENT_TEXT[structure.event]} tone={eventTone(structure.event)} sub={structure.eventLevel !== null ? `${formatPrice(structure.eventLevel)} · ${formatTime(structure.eventTime)}` : undefined} />
      <Metric label="Nearest liquidity above" value={nearest("above") ? formatPrice(nearest("above")!.level) : "None found"} />
      <Metric label="Nearest liquidity below" value={nearest("below") ? formatPrice(nearest("below")!.level) : "None found"} />
    </dl>
  );
  if (compact) return summary;

  return (
    <>
      {summary}
      <h4 className="sub-title">Liquidity pools (nearest {structure.liquidity.length})</h4>
      {structure.liquidity.length === 0 ? <p className="hint">No clustered pivot liquidity found on 4h.</p> : (
        <ul className="rows" aria-label="Liquidity pools">
          {[...structure.liquidity].reverse().map((pool) => (
            <li className="row static" key={`${pool.side}:${pool.level}`}>
              <div className="row-main"><strong className="num">{formatPrice(pool.level)}</strong><span className="row-sub">{SIDE_TEXT[pool.side]} · {pool.touches} touch{pool.touches === 1 ? "" : "es"}</span></div>
              <div className="row-end">{poolState(pool)}</div>
            </li>
          ))}
        </ul>
      )}
      <h4 className="sub-title">Confirmed pivots (last {structure.pivots.length})</h4>
      {structure.pivots.length === 0 ? <p className="hint">No confirmed 4h pivots yet.</p> : (
        <ul className="rows" aria-label="Confirmed pivots">
          {[...structure.pivots].reverse().map((pivot) => (
            <li className="row static" key={`${pivot.type}:${pivot.time}`}>
              <div className="row-main"><strong className="num">{formatPrice(pivot.price)}</strong><span className="row-sub">Swing {pivot.type} · {formatTime(pivot.time)}</span></div>
              <div className="row-end"><span className="row-sub">confirmed {formatTime(pivot.confirmedTime)}</span></div>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">4h ZigZag {structure.deviationPct}% · breaks on {structure.breakMode} · completed candles only{structure.analysisSide === "SHORT" ? " · from the short-side analysis, shown in real prices" : ""}. Sweep = wick through a pool; reclaim = close back on the sweep candle or the next 3.</p>
    </>
  );
}
