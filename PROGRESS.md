# Progress

| Phase | Status |
|---|---|
| Baseline + audit | Done (`docs/audit/`) |
| Repository benchmark + tooling | Done (`docs/research/REPOSITORY_BENCHMARK.md`, `TOOLING_DECISIONS.md`) |
| Target architecture + contracts | Done (`docs/architecture/`) |
| Dual-market data layer | Done |
| Market intelligence | Done |
| Hybrid signal engine (LONG/SHORT) | Done |
| Risk/costs/portfolio | Done (research portfolio; live is per-signal) |
| Backtest rebuild + runs | Done — no positive edge found |
| API/perf/reliability | Done |
| UI/UX | Done — UI 5.0 mobile-first redesign 2026-12-20 (`docs/UI_AUDIT.md`, `docs/MOBILE_UX_TEST_REPORT.md`) |
| Tests/security | Done (unit, integration, E2E) |
| Docs | Done |
| Deployment | Done 2026-12-20 (Vercel production, `master`) |

Open: setup concentration (LSR) and negative backtests (signal research), shared cache/rate limit (needs infra; out of scope), real-device Android test (`docs/ANDROID_DEVICE_TEST.md`, needs a phone).

## Rust experiment + performance (2026-12-24, 6.9.2)
| Phase | Status |
|---|---|
| Audit, baseline, technology evaluation | Done (`RUST-DECISION.md`) |
| Prototypes: parsing, indicators, structure, screening, ranking, regime, backtest, stream state | Implemented and tested (0 differences vs TypeScript) |
| TypeScript optimization | In the app: indicators −95%, backtest −95%, fewer requests; signals bit-identical |
| Live WebSocket engine (reconnect, backpressure) | Not implemented: no feed, project rule |
| Derivatives, portfolio, metrics, breadth in Rust | Not implemented: negligible CPU |
| Regression | typecheck, 140 unit/integration, 40 E2E (desktop + mobile), build: pass |
| Decision | Rust NO-GO for production |

Limitations: one shared VM; Vercel `hnd1` and Binance USD-M (451 here) not measured; no real phone; TREND_PULLBACK and VOLATILITY_EXPANSION absent from Rust parity data.
Remaining: none required. Next latency lever is caching the universe downloads (1.3–1.9 s), which needs a freshness decision.

## Flaw hunt (2026-12-24, 6.10.0)
Fixed: funding intervals, dead pairs and tokenized stocks in the universe, JUP/SYRUP exclusion, carry day bucketing and memory, crash loops, stale views, listing source. Details: `docs/CHANGELOG.md`. Regression: `tests/unit/self-healing.test.ts`, 4 E2E tests.
Open: bStocks tags come from an undocumented Binance endpoint (built-in list as fallback).
