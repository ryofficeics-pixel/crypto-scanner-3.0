# Audit findings

Severity: C critical, H high, M medium, L low. Status: FIXED / DOCUMENTED / OPEN.

## Verified defects (reproduced, then fixed)
| # | Sev | Finding | Evidence | Status |
|---|---|---|---|---|
| F1 | H | Simulator filled gap-through stops at the stop price | Bar open 80 vs stop 95 recorded −5% instead of −20% | FIXED: exit at open; `tests/unit/simulator.test.ts` |
| F2 | H | Missing BTC context scored 0.55 (above neutral) → missing evidence became positive | `lib/scoring.ts` v5 | FIXED: 0.4 + MISSING status; missing funding 0.4 |
| F3 | M | Sharpe mislabelled: per-trade mean/std × sqrt(n) | v5 metrics | FIXED: `perTradeSharpe`, `tStatistic`, daily Sharpe/Sortino √365 |
| F4 | M | Median wrong for even-length arrays | v5 metrics | FIXED + test |
| F5 | M | Portfolio allowed duplicate concurrent positions per symbol | v5 simulator | FIXED: `onePositionPerInstrument` default true |
| F6 | M | Stablecoin exclusion list incomplete (e.g. FDUSD, USDE, PYUSD variants) | `lib/market/binance.ts` | FIXED: expanded `STABLE_BASES` |
| F7 | M | Research listing-age used `Date.now()` → lookahead / non-reproducible | v5 runner | FIXED: `now` injected from historical scan time |
| F8 | M | Manifest/icons referenced but `public/` absent → 404s | `app/layout.tsx` | FIXED: refs removed |
| F9 | L | UI title "v3.1" vs package/signal 5.0.0 | layout/page | FIXED: "Crypto Scanner 3.0", version 6.0.0 |
| F10 | M | No request accounting, no budget, no rate limit on scan route | `app/api/scan` | FIXED: AsyncLocalStorage telemetry, budget 400, 10/min/instance |
| F11 | C | `next` 16.3.4 critical advisory | `npm audit` | FIXED: 16.5.3 |

## Operational / research findings
| # | Sev | Finding | Status |
|---|---|---|---|
| R1 | H | `fapi.binance.com` returns HTTP 451 from this environment (and likely US Vercel regions) | DOCUMENTED; auto fallback to Gate USDT perps; no retry on 451/418 |
| R2 | H | Spot backtest (365d, 10 majors): net −0.48%/trade, CI excludes 0, worse than buy-and-hold | DOCUMENTED (`docs/research/BACKTEST_METHODOLOGY.md`) |
| R3 | H | Futures backtest (100d): net −0.13%/trade, holdout −0.56% (CI excludes 0); EMA-trend baseline +0.28% beats scanner | DOCUMENTED |
| R4 | M | Classification concentration: ~89% of spot backtest signals and nearly all live results are LIQUIDITY_SWEEP_REVERSAL (pre-existing v5 behavior) | OPEN — thresholds not changed silently |
| R5 | M | Costs ≈ 0.25–0.3R per trade on spot (median stop 1.26%) | DOCUMENTED; net R:R now shown |
| R6 | M | Rate limit + any caching are per serverless instance only | DOCUMENTED |
| R7 | L | Residual dev-only advisories (vitest 3 / tinypool) | OPEN (needs vitest 5 + @types/node bump) |
| R8 | L | Binance announcements endpoint failed from this environment | DOCUMENTED; optional source, degrades visibly |
| R9 | M | Survivorship bias: present-day symbol lists | DOCUMENTED in artifacts |
