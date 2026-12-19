> **Superseded (v6.0.0, 2026-12-19):** current state is in `README.md`, `CLAUDE.md`, `PROGRESS.md` and `docs/`. The v5 notes below are kept for history.

# Crypto Scanner v5 handoff

## Verdict

This repository is a PAPER research scanner, not a trading bot. It ranks long-only spot setups from completed public market data and exposes the evidence, data health, entry state, invalidation, target, and real risk/reward. It does not place orders, promise returns, or label a model score as a probability.

## Runtime

- Next.js 16, React 19, TypeScript, Vercel serverless
- No API keys, database, Redis, queue, worker, WebSocket service, or execution path
- Required source: Binance public spot REST
- Optional sources: Gate spot tickers, Binance futures funding, Binance announcements
- Signal version: `v5.0.0`
- Node.js 20 is the CI baseline

Run locally:

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run dev
```

Open `http://localhost:3000`.

## Production flow

1. `GET /api/scan` loads Binance 24-hour tickers once.
2. The cheap funnel filters liquid USDT spot markets, mixes volume leaders and deterministic explorers, and selects 20 to 35 symbols. Default: 25.
3. Gate prices are loaded with one all-tickers request. Funding, announcements, and BTC context are optional and run in parallel.
4. The deep stage loads completed 15-minute, 1-hour, and 4-hour candles for each candidate with bounded concurrency.
5. Each result is validated, classified into one setup family, scored by independent evidence families, and assigned a structure-based plan.
6. The response includes successful results, symbol failures, source health, scan duration, and candidate counts.

The required Binance overview fails closed with HTTP 502. Optional-source failures degrade the response visibly and do not fabricate replacement data. A missing or non-finite live price is rejected. Gate disagreement above 3 percent invalidates a setup.

## Market data layer

`lib/market/` owns provider access and shared types.

- `http.ts`: timeout, retry, response validation, and explicit source errors
- `binance.ts`: overview, broad candidate data, native interval klines, and completed-candle filtering
- `gate.ts`: one all-tickers cross-reference request and price validation
- `candidates.ts`: deterministic broad-to-deep ranking with inclusion reasons
- `types.ts`: candles, candidates, validation, and source-health contracts

The scan route never substitutes arbitrary prices. Completed candles are the analytical fallback when the live ticker endpoint is unavailable for a symbol.

## Signal semantics

Structure uses confirmed pivots only. A pivot becomes confirmed after the right-side lookback has closed. BOS and CHoCH require a completed candle close beyond a confirmed level. Developing pivots are exposed separately and cannot confirm structure or patterns.

Liquidity naming follows the traded level:

- Buy-side liquidity sits above confirmed highs.
- Sell-side liquidity sits below confirmed lows.
- A sweep requires price to trade through the level.
- A reclaim requires a completed close back across the level.

Regime slope is normalized by ATR, so multiplying every price by a constant does not change the classification. Indicator outputs are finite values or `null`; `NaN` is not a signal.

The setup families are:

- `TREND_PULLBACK`
- `BREAKOUT_CONTINUATION`
- `LIQUIDITY_SWEEP_REVERSAL`
- `MEAN_REVERSION`
- `EARLY_MOMENTUM`
- `NEW_LISTING`
- `NO_VALID_SETUP`

Quality is a 0 to 100 heuristic score, not a win probability. It combines structure, trend, momentum, participation, mean reversion, derivatives, and market context with setup-specific weights. Correlated momentum indicators are grouped instead of counted as independent votes. Funding is contextual and cannot create a setup by itself. BTC context changes the market-context evidence family; it does not mutate tiers after scoring.

## Trade-plan semantics

- `MARKET`: the current completed-state setup is already triggered.
- `LIMIT`: the entry level has not filled; UI status is `WAITING_ENTRY` or `DEGRADED_DATA`.
- `WAIT_FOR_CONFIRMATION`: no entry is active; UI status is `WATCH`.

Stops prefer confirmed structure and fall back to ATR only when structure is unavailable. Targets prefer opposing liquidity or recent structure. Reported risk/reward is calculated from the displayed entry, stop, and target. Low-R plans are invalidated instead of being padded with unrealistic targets.

## UI decisions

The interface is mobile-first and deliberately information-dense: scan controls and data health first, then setup cards. Cards lead with setup, quality, entry state, stop, target, risk/reward, and blockers. Detailed evidence is collapsed behind a native button.

The visual system uses solid dark surfaces, one blue action accent, semantic status colors, visible focus, 44-pixel controls, and reduced-motion support. It avoids glass effects, decorative gradients, permanent sidebars, and dense desktop-only tables because they add noise without improving the decision.

## Research backtest

`npm run backtest -- --symbols BTCUSDT,ETHUSDT,SOLUSDT --days 180`

The research runner downloads native Binance 15-minute, 1-hour, and 4-hour candles. At every decision timestamp it slices data point-in-time, reuses production pivots, structure, regime, indicators, and scoring, then simulates the next candles.

Simulation includes:

- unfilled limit orders
- invalidation before fill
- stop/target collisions with a conservative stop-first default
- fees and slippage
- position sizing and finite portfolio capital
- walk-forward train/test summaries
- breakdowns by symbol, setup, regime, quality bucket, and BTC context
- JSON and Markdown artifacts under `research/artifacts/`

Limitations: public historical candles do not reconstruct order-book queue position, spreads, delistings, full announcement history, or the exact contemporaneous tradable universe. Results are research evidence, not expected live returns.

## Tests and workflows

Vitest covers scale invariance, finite outputs, short histories, confirmed pivots, developing-pivot exclusion, BOS/CHoCH breaks, liquidity semantics, sweeps/reclaims, limit-order fills, no-future-data helpers, provider degradation, funding isolation, and correlated-evidence grouping. Golden fixtures contain dated native Binance candles with source URLs.

- `.github/workflows/ci.yml`: install, typecheck, tests, and production build on pushes and pull requests
- `.github/workflows/research.yml`: manual, parameterized backtest with uploaded artifacts

## Deployment

Import the GitHub repository into Vercel. No environment variables are required. `vercel.json` keeps the scan route at a 60-second maximum duration; actual availability depends on the selected Vercel plan. The scanner remains serverless, so in-memory cache and rate-limit state are best-effort per instance.

## Known constraints

- Public providers can rate-limit, change response shapes, or block a hosting region.
- Optional Gate, funding, or announcement outages produce degraded evidence.
- A 3-percent cross-exchange threshold catches gross disagreement, not all bad ticks.
- Setup thresholds are hypotheses until the walk-forward artifacts show stability across symbols and regimes.
- Pattern detection is geometric and confirmed-pivot based; it is not discretionary chart reading.
- There is no order execution or live trading safety layer because execution is intentionally out of scope.

## Current priority

P0: keep CI green and review degraded-source behavior after deployment.

P1: run the manual research workflow over a representative symbol set and inspect out-of-sample results, drawdown, fill rate, and sample size.

P2: calibrate thresholds only if the artifacts show stable out-of-sample improvement. Do not optimize for headline win rate.

P3: do not add a database, worker, bot, or execution system until the scanner has demonstrated research value.
