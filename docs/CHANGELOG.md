# Changelog

## 6.0.0 — 2026-12-19
Added
- USDT perpetual market (Binance USD-M → Gate USDT fallback); `market=spot|futures|combined`.
- Canonical instrument identity; direction-aware engine (perps LONG + SHORT, spot LONG only).
- Derivatives context (funding, basis, OI change), volatility/liquidity, RS vs BTC, breadth + regime.
- Cost model + net R:R; evidence detail/coverage; lifecycle; signal id; warnings; alternative direction.
- Experimental VOLATILITY_EXPANSION setup (tier capped at B).
- Per-scan telemetry, request budget, error categories, rate limit, failure details, funnel stats.
- Research: direction-aware simulator, funding, walk-forward, holdout, stress, baselines, ablation, bootstrap CI, artifacts with checksums.
- Playwright E2E (desktop + mobile); security headers; docs.
Fixed
- Gap-through stops, missing-context positive bias, Sharpe labelling, even median, duplicate positions, stablecoin list, research `Date.now()` lookahead, missing public assets, version label. See `docs/audit/FINDINGS.md`.
Changed
- `next` 16.5.3. Response `schemaVersion: 2` (additive). Missing BTC context 0.55 → 0.4 (documented semantic change).
Unchanged
- LONG evidence formulas, setup weights, tier thresholds (S 80 / A 68 / B 55).
