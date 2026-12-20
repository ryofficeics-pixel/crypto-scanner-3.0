"use client";

import { useEffect, useRef, useState } from "react";
import type { IChartApi, ISeriesApi, IPriceLine, UTCTimestamp } from "lightweight-charts";
import type { ChartCandles } from "@/lib/market/chart-candles";
import { formatTime, pricePrecision } from "./format";
import { Notice, Segmented, Skeleton } from "./ui";

type Interval = "15m" | "1h" | "4h";
interface Level { price: number; label: string; color: string }

/**
 * Candles + volume from /api/candles (completed candles only, same validated fetchers as the scan).
 * lightweight-charts is loaded on demand; the chart is created once and only its data changes with the timeframe.
 */
export function PriceChart({ symbol, market, exchange, levels }: { symbol: string; market: "spot" | "futures"; exchange: "BINANCE" | "GATE"; levels: Level[] }) {
  const [interval, setInterval] = useState<Interval>("1h");
  const [state, setState] = useState<{ status: "loading" } | { status: "ok"; data: ChartCandles } | { status: "error"; error: string }>({ status: "loading" });
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<{ api: IChartApi; candles: ISeriesApi<"Candlestick">; volume: ISeriesApi<"Histogram">; lines: IPriceLine[] } | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    setState({ status: "loading" });
    fetch(`/api/candles?symbol=${symbol}&market=${market}&exchange=${exchange}&interval=${interval}&limit=200`, { signal: abort.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error((payload as { error?: string }).error ?? `HTTP ${response.status}`);
        const data = payload as ChartCandles;
        if (!Array.isArray(data.candles) || data.candles.length === 0) throw new Error("No completed candles returned");
        setState({ status: "ok", data });
      })
      .catch((cause) => { if (!abort.signal.aborted) setState({ status: "error", error: cause instanceof Error ? cause.message : "unavailable" }); });
    return () => abort.abort();
  }, [symbol, market, exchange, interval]);

  useEffect(() => {
    if (state.status !== "ok" || !container.current) return;
    let cancelled = false;
    (async () => {
      const lib = await import("lightweight-charts");
      if (cancelled || !container.current) return;
      if (!chart.current) {
        const api = lib.createChart(container.current, {
          autoSize: true,
          layout: { background: { color: "transparent" }, textColor: "#9aa6b8", fontSize: 11, attributionLogo: true },
          grid: { vertLines: { color: "#1c2431" }, horzLines: { color: "#1c2431" } },
          rightPriceScale: { borderColor: "#2a3442" },
          timeScale: { borderColor: "#2a3442", timeVisible: true, secondsVisible: false },
          crosshair: { mode: lib.CrosshairMode.Normal },
          localization: { timeFormatter: (time: number) => formatTime(time * 1000) },
        });
        const candles = api.addSeries(lib.CandlestickSeries, { upColor: "#2fbf8a", downColor: "#f0616d", borderVisible: false, wickUpColor: "#2fbf8a", wickDownColor: "#f0616d" });
        const volume = api.addSeries(lib.HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "" });
        volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
        chart.current = { api, candles, volume, lines: [] };
      }
      const { candles, volume, api } = chart.current;
      const rows = state.data.candles;
      const precision = pricePrecision(rows.length ? rows[rows.length - 1][4] : NaN);
      candles.applyOptions({ priceFormat: { type: "price", precision, minMove: 10 ** -precision } });
      candles.setData(rows.map(([t, o, h, l, c]) => ({ time: Math.floor(t / 1000) as UTCTimestamp, open: o, high: h, low: l, close: c })));
      volume.setData(rows.map(([t, o, , , c, v]) => ({ time: Math.floor(t / 1000) as UTCTimestamp, value: v, color: c >= o ? "rgba(47,191,138,0.35)" : "rgba(240,97,109,0.35)" })));
      for (const line of chart.current.lines) candles.removePriceLine(line);
      chart.current.lines = levels.filter((level) => Number.isFinite(level.price) && level.price > 0).map((level) => candles.createPriceLine({ price: level.price, color: level.color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: level.label }));
      api.timeScale().fitContent();
    })();
    return () => { cancelled = true; };
  }, [state, levels]);

  useEffect(() => () => { chart.current?.api.remove(); chart.current = null; }, []);

  return (
    <div className="chart">
      <div className="chart-head">
        <Segmented<Interval> label="Chart timeframe" value={interval} onChange={setInterval} options={[{ value: "15m", label: "15m" }, { value: "1h", label: "1h" }, { value: "4h", label: "4h" }]} />
        {state.status === "ok" && <span className="hint">{state.data.candles.length} completed candles{state.data.gaps > 0 ? ` · ${state.data.gaps} gaps` : ""} · {exchange === "GATE" ? "Gate" : "Binance"} {market}</span>}
      </div>
      <div className="chart-box" ref={container} role="img" aria-label={`${symbol} ${interval} candlestick chart with volume`}>
        {state.status === "loading" && !chart.current && <Skeleton lines={4} />}
      </div>
      {state.status === "error" && <Notice tone="neg" role="status">Chart unavailable: {state.error}. No synthetic candles are drawn.</Notice>}
    </div>
  );
}
