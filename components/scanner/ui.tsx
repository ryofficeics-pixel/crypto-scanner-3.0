"use client";

import type { ReactNode } from "react";
import type { ScanResult } from "@/lib/scoring";
import type { SourceState } from "@/lib/market/types";
import { displayDirection, isPerp, readable } from "./format";

type Tone = "pos" | "neg" | "warn" | "info" | "neutral";

export function Tag({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span className={`tag tag-${tone}`} title={title}>{children}</span>;
}

export function MarketTag({ result }: { result: ScanResult }) {
  const perp = isPerp(result);
  const exchange = result.instrument?.exchange === "GATE" ? "Gate" : "Binance";
  return <Tag tone={perp ? "info" : "neutral"}>{perp ? `PERP · ${exchange}` : `SPOT · ${exchange}`}</Tag>;
}

export function DirectionTag({ result }: { result: ScanResult }) {
  const direction = displayDirection(result);
  if (direction === "LONG") return <Tag tone="pos">▲ LONG</Tag>;
  if (direction === "SHORT") return <Tag tone="neg">▼ SHORT</Tag>;
  return <Tag>WATCH</Tag>;
}

const STATUS_TONE: Record<string, Tone> = { READY: "pos", WAITING_ENTRY: "info", WATCH: "neutral", DEGRADED_DATA: "warn", INVALID: "neg" };
const STATUS_TEXT: Record<string, string> = { READY: "Ready", WAITING_ENTRY: "Waiting entry", WATCH: "Watch", DEGRADED_DATA: "Degraded data", INVALID: "Invalid" };

export function StatusTag({ status }: { status: string }) {
  return <Tag tone={STATUS_TONE[status] ?? "neutral"}>{STATUS_TEXT[status] ?? readable(status)}</Tag>;
}

export function HoldingTag() {
  return <Tag tone="warn" title="Pinned holding: always deep-scanned, never exempt from validation">PINNED</Tag>;
}

const SOURCE_TONE: Record<SourceState, Tone> = { ok: "pos", degraded: "warn", stale: "warn", failed: "neg", not_configured: "neutral" };
export function SourceTag({ state }: { state: SourceState }) {
  const symbol = state === "ok" ? "●" : state === "failed" ? "✕" : state === "not_configured" ? "○" : "▲";
  return <Tag tone={SOURCE_TONE[state]}>{symbol} {readable(state)}</Tag>;
}

export function Section({ title, id, action, children, className = "" }: { title: string; id: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`section ${className}`} aria-labelledby={id}>
      <div className="section-head">
        <h2 id={id}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Metric({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: Tone; sub?: ReactNode }) {
  return (
    <div className="metric">
      <dt>{label}</dt>
      <dd className={tone ? `tone-${tone}` : undefined}>{value}</dd>
      {sub && <dd className="metric-sub">{sub}</dd>}
    </div>
  );
}

export function Notice({ tone, children, role }: { tone: "warn" | "neg" | "info" | "neutral"; children: ReactNode; role?: "status" | "alert" }) {
  return <div className={`notice notice-${tone}`} role={role}>{children}</div>;
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return <div className="skeleton" aria-hidden="true">{Array.from({ length: lines }, (_, index) => <span key={index} />)}</div>;
}

export function Segmented<T extends string>({ label, value, options, onChange, className = "" }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void; className?: string }) {
  return (
    <div className={`segmented ${className}`} role="group" aria-label={label}>
      {options.map((option) => (
        <button type="button" key={option.value} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>
      ))}
    </div>
  );
}

export function toneOf(value: number | null | undefined): Tone | undefined {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) return undefined;
  return value > 0 ? "pos" : "neg";
}
