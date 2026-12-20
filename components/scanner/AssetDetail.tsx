"use client";

import { useEffect, useMemo, useRef } from "react";
import type { ScanResult } from "@/lib/scoring";
import { baseAsset, formatPrice, formatTime, isPerp, pct, readable, validationText, venueLabel } from "./format";
import { DerivativesPanel, EvidencePanel, TradePlan, entryStateText } from "./OpportunityCard";
import { PriceChart } from "./PriceChart";
import { DirectionTag, HoldingTag, MarketTag, Metric, Notice, StatusTag, toneOf } from "./ui";

function Disclosure({ title, open = false, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="disclosure" open={open}>
      <summary>{title}</summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}

/** Full-screen sheet on mobile, centred dialog on desktop. Native <dialog>: focus handling and Esc come from the browser. */
export function AssetDetail({ result, missingKey, onClose }: { result: ScanResult | null; missingKey: string | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  const levels = useMemo(() => result ? [
    { price: result.entry, label: "Entry", color: "#4c8dff" },
    { price: result.stopLoss, label: "Stop", color: "#f0616d" },
    { price: result.takeProfit1, label: "T1", color: "#2fbf8a" },
  ] : [], [result]);

  return (
    <dialog ref={dialog} className="sheet" aria-labelledby="asset-title" onClose={onClose} onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className="sheet-bar">
        <button type="button" className="btn-ghost" onClick={onClose} aria-label="Close asset detail">← Back</button>
        {result && <div className="tags"><MarketTag result={result} /><DirectionTag result={result} /><StatusTag status={result.status} />{result.holding && <HoldingTag />}</div>}
      </div>
      {!result ? (
        <div className="sheet-body">
          <h2 id="asset-title">{missingKey ?? "Asset"}</h2>
          <Notice tone="warn" role="status">This asset is not in the current scan for the selected market. Switch market or run a new scan.</Notice>
        </div>
      ) : (
        <div className="sheet-body">
          <header className="asset-head">
            <div>
              <h2 id="asset-title"><span className="sym">{baseAsset(result)}</span><span className="quote">/USDT</span></h2>
              <p className="hint">{venueLabel(result)} · {isPerp(result) ? "long and short analysed" : "long only"}</p>
            </div>
            <div className="card-price">
              <span className="num big">{formatPrice(result.price)}</span>
              <span className={`num tone-${toneOf(result.priceChangePercent) ?? "neutral"}`}>{pct(result.priceChangePercent)} 24h</span>
            </div>
          </header>

          <PriceChart symbol={result.symbol} market={isPerp(result) ? "futures" : "spot"} exchange={result.instrument?.exchange === "GATE" ? "GATE" : "BINANCE"} levels={levels} />

          <Disclosure title="Trade plan" open>
            <TradePlan result={result} />
            <p className="detail-line">Invalidation: price through the stop at {formatPrice(result.stopLoss)} {result.stopBasis === "ATR_FALLBACK" ? "(ATR fallback, no structural level)" : "(structure)"}. Target 2: {formatPrice(result.takeProfit2)} ({Number.isFinite(result.riskRewardT2) ? `${result.riskRewardT2.toFixed(1)}R` : "n/a"}).</p>
            {result.setup.blockers.map((item) => <p className="detail-line tone-neg" key={item}>✕ {item}</p>)}
          </Disclosure>

          <Disclosure title={`Setup analysis · ${readable(result.setup.type)} · score ${result.setup.qualityScore}/100`} open>
            <dl className="metrics metrics-4">
              <Metric label="Tier" value={result.tier} />
              <Metric label="Entry state" value={entryStateText(result)} />
              <Metric label="Regime" value={readable(result.regime.regime)} sub={result.regime.description} />
              <Metric label="BTC context" value={result.marketContext.available === false ? "Unavailable" : readable(result.marketContext.riskMode)} sub={result.marketContext.reason} />
            </dl>
            {result.setup.scoreExplanation && <p className="detail-line">{result.setup.scoreExplanation}</p>}
            <EvidencePanel result={result} />
            {result.setup.warnings.map((warning) => <p className="detail-line tone-warn" key={warning}>▲ {warning}</p>)}
          </Disclosure>

          <Disclosure title="Market structure">
            <dl className="metrics metrics-4">
              <Metric label="Latest structure event" value={readable(result.structureEvent)} />
              <Metric label="4h trend" value={result.trend4h} />
              <Metric label="Pattern" value={`${readable(result.pattern.type)} · ${readable(result.pattern.status)}`} sub={result.pattern.description} />
              <Metric label="Nearest liquidity" value={result.liquidityPrice !== null ? formatPrice(result.liquidityPrice) : "n/a"} sub={result.nearLiquidity ? "Price is near this level" : undefined} />
            </dl>
            <p className="hint">The API exposes the latest structure event and pattern; individual pivots, BOS/CHoCH levels and sweeps are evaluated in the engine but not returned, so they are not drawn.</p>
          </Disclosure>

          <Disclosure title="Indicators">
            <dl className="metrics metrics-4">
              <Metric label="ATR % (1h)" value={pct(result.volatility?.natrPct, 2, false)} />
              <Metric label="Realised vol (ann.)" value={pct(result.volatility?.realizedVolPct, 0, false)} />
              <Metric label="Relative volume (15m)" value={result.volatility?.relativeVolume != null ? `${result.volatility.relativeVolume.toFixed(2)}×` : "n/a"} />
              <Metric label="24h / 7d return" value={`${pct(result.relativeStrength?.returns.h24, 1)} / ${pct(result.relativeStrength?.returns.d7, 1)}`} />
              <Metric label="vs BTC 24h" value={result.relativeStrength?.vsBenchmark ? pct(result.relativeStrength.vsBenchmark.h24, 1) : "n/a"} />
              <Metric label="Liquidity tier" value={result.volatility ? readable(result.volatility.liquidityTier) : "n/a"} />
            </dl>
          </Disclosure>

          {isPerp(result) && <Disclosure title="Derivatives"><DerivativesPanel result={result} /></Disclosure>}

          <Disclosure title="Data diagnostics">
            <dl className="metrics metrics-4">
              <Metric label="Price source" value={readable(result.priceSource)} />
              <Metric label="Price validation" value={validationText(result.priceValidationStatus)} tone={result.priceValidationStatus === "VALIDATED" ? "pos" : "warn"} />
              <Metric label="Binance / Gate price" value={`${formatPrice(result.binancePrice)} / ${formatPrice(result.gatePrice)}`} sub={result.priceDiscrepancyPct !== null ? `Disagreement ${pct(result.priceDiscrepancyPct, 2, false)}` : undefined} />
              <Metric label="Signal candle close" value={formatTime(result.signalTime)} />
            </dl>
            <p className="hint">Candle policy: {readable(result.candlePolicy)}. Signal {result.signalVersion ?? "n/a"}. Costs: {result.costs ? `${result.costs.roundTripCostPct.toFixed(2)}% round trip` : "n/a"}.</p>
          </Disclosure>
          <p className="hint">Research decision support only. This app places no orders and manages no positions.</p>
        </div>
      )}
    </dialog>
  );
}
