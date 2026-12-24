# Repository map (v6)

| Path | Role |
|---|---|
| `app/page.tsx`, `app/globals.css`, `app/layout.tsx` | Renders `ScannerApp`; design tokens/styles; shell |
| `components/scanner/*` | UI 5.0: App shell/nav, Overview, Opportunities, Scanner, Holdings, Research, More (context, announcements, diagnostics, settings), AssetDetail, PriceChart, OpportunityCard, hooks, health, format |
| `app/api/candles/route.ts`, `lib/market/chart-candles.ts` | Chart candles (validated, completed only) |
| `app/api/holdings/route.ts` | Pinned holdings in spot + perps (holdings-only `runScan`) |
| `app/api/carry/route.ts`, `lib/strategies/carry-live.ts`, `lib/strategies/novel.ts` | Funding-carry monitor; novel-rule research engine |
| `lib/research/scanner-backtest.ts` | Frozen scanner backtest summary for the Research view |
| `scripts/ui-measure.ts`, `scripts/ui-screens.ts` | UI performance measurement; screenshot generation |
| `app/api/scan/route.ts` | `GET /api/scan?market=spot\|futures\|combined&limit=20..100&futuresProvider=auto\|binance\|gate` |
| `app/api/announcements/route.ts` | Binance listing announcements (optional source) |
| `lib/scan/run-scan.ts` | Scan orchestration: universes, funnel, deep scan, breadth, health, request stats |
| `lib/scan/concurrency.ts`, `lib/scan/rate-limit.ts` | Bounded concurrency; per-instance rate limiter |
| `lib/market/http.ts` | Fetch with timeout/retry/Retry-After, error categories, per-scan telemetry + budget |
| `lib/market/binance.ts`, `gate.ts`, `candidates.ts`, `types.ts` | Spot data, Gate cross-check, candidate funnel, shared contracts |
| `lib/market/futures/*` | USDT-perpetual providers: Binance USD-M, Gate USDT; auto fallback |
| `lib/analytics/*` | Volatility/liquidity, relative strength, breadth + regime; `btc-regime.ts` BTC daily vs SMA100 (spot gate) |
| `lib/signals/costs.ts`, `derivatives.ts` | Cost model + net R:R; funding/basis/OI context; futures price validation |
| `lib/scoring.ts` | Signal engine: evidence families, setup classification, plans, LONG/SHORT, perps both sides |
| `rust-engine/`, `RUST-DECISION.md` | Isolated Rust/WASM experiment, benchmarks and decision; not used by the app |
| `tests/reference/` | Frozen 6.9.1 indicators (test oracle) |
| `lib/indicators.ts`, `smc.ts`, `zigzag.ts`, `patterns.ts`, `regime.ts` | Indicator + structure primitives (v5, unchanged semantics) |
| `lib/structure-summary.ts` | Read-only 4h structure summary attached to `ScanResult.structure` |
| `lib/binance.ts`, `lib/futures.ts`, `lib/price-validator.ts`, `lib/announcements.ts` | Legacy/compat modules (kept) |
| `lib/strategies/extreme.ts`, `extreme-live.ts`, `app/api/extreme/route.ts` | Extreme strategy engine (shared with research), live signal, API |
| `research/strategies/*` | Strategy search (pre-registered protocol) and torture tests |
| `research/signals/*` | Bulk Binance loader; v6.1 rules experiment (SIGNAL_RULES_V61.md); spot edge experiment (SPOT_EDGE_V62.md) |
| `research/backtest/*` | Data slicing, simulator, metrics, runner (walk-forward, stress, baselines, ablation) |
| `scripts/backtest.ts` | Research CLI; artifacts → `research/artifacts/` (gitignored) |
| `scripts/make-e2e-fixture.ts` | Regenerates synthetic E2E fixtures |
| `tests/unit`, `tests/integration`, `tests/e2e` | Vitest unit/integration; Playwright E2E (desktop + mobile) |
| `.github/workflows/ci.yml`, `research.yml` | CI (typecheck, test, build, e2e); manual research run |
| `docs/` | Audit, architecture, research, operations docs |
