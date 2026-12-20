# Crypto Scanner 5.0 (engine v6.0.0)

Research scanner for Binance spot and USDT perpetuals (Binance USD-M or Gate fallback). Ranks setups from completed public candles with transparent evidence, costs, and data health.

> Not financial advice. Not a trading bot. Quality score is a ranking, not a probability. Backtests to date show **no positive net edge** (`docs/research/BACKTEST_METHODOLOGY.md`).

Quick start
```
npm ci
npm run dev        # http://localhost:3000
```
Extreme strategy: BTC 100-day trend filter (`/api/extreme`, evidence in `docs/research/EXTREME_STRATEGY.md`).

Pinned holdings: ZEREBRO, EVAA (Gate spot + Gate USDT perps; env `HOLDINGS`).

UI: mobile-first (`docs/UI_DESIGN_SYSTEM.md`, test report `docs/MOBILE_UX_TEST_REPORT.md`).

API: `GET /api/scan?market=spot|futures|combined&limit=20..100&futuresProvider=auto|binance|gate`

Verify
```
npm run typecheck && npm test && npm run build && npm run e2e -- --trace off
```

Docs
- Audit: `docs/audit/` · Architecture: `docs/architecture/` · Research: `docs/research/` · Ops: `docs/operations/` · Changes: `docs/CHANGELOG.md`
