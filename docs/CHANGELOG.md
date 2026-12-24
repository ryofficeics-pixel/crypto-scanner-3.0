# Changelog

## 6.10.1 — 2026-12-24 · `SIGNAL_VERSION` unchanged (v6.1.1)
Fixed
- Non-ASCII Binance spot pairs (e.g. `币安人生USDT`) are excluded before selection. They always failed validation, wasting a scan slot and marking the scan "Degraded".

## 6.10.0 — 2026-12-24 · `SIGNAL_VERSION` v6.1.1 (inputs corrected; rules, weights and thresholds unchanged)
Fixed: signal inputs
- Binance USD-M funding interval was hardcoded to 8h. In a production scan 39 of 62 perps settled more often, so funding cost and crowding were understated at least 2×. Now read from `/fapi/v1/fundingInfo`; unknown or contradicted intervals leave funding evidence MISSING and degrade the provider.
- Spot universe: 200 delisted/halted pairs (24h window older than 2h) and 131 tokenized stocks ("bStocks") no longer take deep-scan slots or count in breadth. Pinned holdings are unaffected.
- `JUP`, `SYRUP` and `UP` were dropped as "leveraged tokens" (suffix match). Only real leveraged-token names are dropped now.
- Stablecoins `U`, `RWUSD`, `KGST` excluded. Gate stock/index/metal/forex/commodity contracts excluded from the perp fallback. Non-ASCII Binance perps excluded, as on every other market.
Fixed: funding carry (`carry-1.0.1`)
- Settlements stamped a few ms after 00:00 UTC were counted in the wrong day. History was 30 days, too short for the entry/exit memory. Replay of 25 perps, 2023-01 → 2026-11 (34,070 symbol-days): 402 and 795 wrong states respectively.
- `stateKnown: false` ("Unknown") when the history holds neither an entry nor an exit. A missing old day no longer rejects the symbol; nothing before it is used.
Fixed: app
- An unreadable cached scan crashed every page load until site data was cleared. Cached and fetched scans are now checked; bad ones are discarded. New crash screen clears cached scans.
- A malformed `#/…/asset/%…` link crashed the app.
- Holdings, BTC daily trend and carry were loaded once and never again. They now refresh (5 min / 30 min / 30 min), retry a minute after a failure, and Scan also refreshes holdings. Returning to the app or going back online refreshes overdue data. All follow the auto-refresh setting, except the retry of a failed scan when back online.
- Listing announcements always failed (HTTP 400: page size 30 is not accepted), which kept spot scans permanently "Degraded".
- SHORT results described the mirror image of their chart pattern (type "head and shoulders", text "Inverse H&S"). Text only.
- "Disagreement" between Binance and Gate prices was shown 100× too small.
Added
- `sourceHealth.tokenizedStocks` (additive): `degraded` when the tag source fails and the built-in list of 2026-12-24 is used.

## 6.9.2 — 2026-12-24 · performance only, `SIGNAL_VERSION` unchanged (v6.1.0)
Changed
- Indicator kernel rewritten without `technicalindicators` (now dev-only). Output bit-identical; indicator time −95%, backtests ~20× faster.
- `parseCandle`: same validation, −28% parse time.
- Futures and holdings scans no longer request rolling 1h changes, which they never used (8 fewer requests). Spot scans reuse the BTC/ETH context candles (6 fewer).
- Gate-only holdings are scanned first (shorter spot scans). Entries in `failures` may appear in a different order.
Added
- `rust-engine/`: isolated experiment, not used by the app. Decision: NO-GO (`RUST-DECISION.md`).

## 6.9.1 — 2026-12-20 · research only, `SIGNAL_VERSION` unchanged (v6.1.0)
Added
- Pre-registered spot edge experiment (docs/research/SPOT_EDGE_V62.md, `research/signals/spot-edge-experiment.ts`).
  - Six filters/exits tested; none non-negative after costs.
  - The leading candidate (RS vs BTC + 3R target) failed confirmation on 2019–2022 data.
  - Spot signal rules not changed.
- Research view: note on the spot follow-up.
- `research/signals/bulk-data.ts`: shared bulk-data loader. `runner.ts` exports `evaluate`, `variant` and `Decision`.

## 6.9.0 — 2026-12-20 · `SIGNAL_VERSION` v6.1.0
Changed (signal semantics, pre-registered: docs/research/SIGNAL_RULES_V61.md)
- Spot: LONG blocked when BTC's last completed daily close is at or below its 100-day SMA. An unavailable regime also blocks (fail closed).
- USDT perps: `LIQUIDITY_SWEEP_REVERSAL`, the structure evidence from a sweep, and the sweep-based stop require a reclaim within the last 6 completed 4h bars, with price still above the swept level.
- 4-year test (2022-12 → 2026-11, 10 majors): spot −0.383 → −0.330 %/trade, still negative. Perps −0.209 → −0.058 %/trade, CI [−0.199, +0.086], so no proven edge. Perp LSR share 90% → 7%. Spot LSR share is still 88%.
Added
- `/api/scan`: `btcRegime` and `sourceHealth.btcDaily` (additive).
- `ScanOptions.rules` / `RunnerConfig.rules` (`V600_RULES` reproduces v6.0.0).
- Research view: v6.1 experiment table.

## 6.8.0 — 2026-12-20
Added
- `GET /api/holdings` (additive): pinned holdings (ZEREBRO, EVAA) in spot and USDT perps via `runScan` holdings-only mode. Same engine, validation and per-symbol results as `/api/scan`.
- Holdings view shows every holding in both markets regardless of the market selector; missing listings are named with their reason; fails closed with retry. Asset detail opens holdings from either market.
Changed
- E2E chart fixture scaled to the spot fixture's price so plan lines sit on the chart; new `holdings.json` fixture.
- Tooling: vitest 3 → 5.1.2, `@types/node` 22, CI Node 20 → 22 (vitest 5 requires Node ≥ 22.12; Node 20 is end-of-life).

## 6.7.2 — 2026-12-20
Fixed
- Chart labels (last price, entry/stop/target lines, crosshair) use the trade plan's `formatPrice`, so they match the plan text exactly (was e.g. stop 0.0837 on chart vs 0.0838 in plan). Axis ticks keep one shared precision.

## 6.7.1 — 2026-12-20
Fixed
- Symbol validation accepts single-letter ASCII bases (`WUSDT`, `UUSDT` were rejected). One shared rule `USDT_SYMBOL_RE` (`^[A-Z0-9]{1,24}USDT$`) for Binance spot, Gate spot, `/api/candles` and `HOLDINGS`. Non-ASCII symbols still fail closed.

## 6.7.0 — 2026-12-20
Changed
- Broader deep scan: `limit` 20–100 per market (was 20–35). Defaults 60 (spot/futures) and 40 per market for combined (was 25/20). Discovery universe, liquidity floor ($500k 24h), ranking, exploration slots and signal logic unchanged; `SIGNAL_VERSION` v6.0.0.
- Request budget scales with depth: `150 + 6 × limit × markets` (was fixed 400).
- Gate USDT perps (fallback provider) capped at 60 contracts per scan to stay within Gate's public rate limit.
- Research/backtest default depth unchanged (25).

## 6.6.1 — 2026-12-20
Fixed
- UI: liquidity pool labels read "from swing highs/lows" instead of "above highs/below lows" (a pool can sit on either side of price after a break). Text only.

## 6.6.0 — 2026-12-20
Added
- `ScanResult.structure` (additive, optional): 4h confirmed pivots, latest BOS/CHoCH (level + time), nearest liquidity pools with sweep/reclaim state. Taken from the engine's existing computation; scores, setups, thresholds and `SIGNAL_VERSION` (v6.0.0) unchanged. Pinned holdings (ZEREBRO, EVAA) included.
- UI: asset detail "Market structure" lists pivots and liquidity pools; chart draws the BOS/CHoCH level; Holdings shows a 4h structure summary per pinned holding.

## 6.5.0 — 2026-12-20 (UI label 5.0)
Added
- Mobile-first UI 5.0 (`components/scanner/*`): bottom nav (Overview, Opportunities, Scanner, Holdings, More), desktop sidebar, hash routes, asset detail dialog with candlestick + volume chart, compact scanner rows with search/filters/sort, Holdings, Research (Extreme, carry, frozen scanner backtest, failed experiments), Diagnostics, Settings.
- `GET /api/candles` (additive): completed candles for the chart, validated symbol/market/exchange/interval/limit; reuses existing adapters; 400/502 fail closed.
- Dependency `lightweight-charts` 5.4.0 (Apache-2.0), dynamically imported in asset detail only.
- `lib/research/scanner-backtest.ts`: frozen v6.0.0 backtest summary (from `docs/research/BACKTEST_METHODOLOGY.md`) shown in Research.
Changed
- `app/page.tsx` renders `ScannerApp`; `app/globals.css` rewritten (tokens in `docs/UI_DESIGN_SYSTEM.md`).
- Mobile CLS 0.43–0.79 → ≤0.061 (`docs/MOBILE_UX_TEST_REPORT.md`).
Unchanged
- Signal engine, `SIGNAL_VERSION`, scoring, thresholds, `/api/scan`, `/api/extreme`, `/api/carry` contracts.

## 6.4.0 — 2026-12-20
Added
- Research: seven novel rules tested with fixed parameters and a pre-registered winner rule (`docs/research/NOVEL_STRATEGIES.md`). One passed (funding carry), economically tiny on holdout (+0.4%/yr).
- `GET /api/carry` (`carry-1.0.0`): live funding-carry state for 25 perps plus frozen evidence and the failed-experiment list. Additive; no change to scan signals.
- `backtest()` accepts an optional custom weight function (default behaviour unchanged).

## 6.3.0 — 2026-12-20
Added
- Extreme (`extreme-1.1.0`): pinned holdings get the same 100-day rule (spot hold/cash; perp long/short). Data: Binance spot daily, else Gate spot daily (completed candles only). Fails closed per holding; one failure never hides BTC or other holdings.
- Per-holding in-sample replay (rule vs buy & hold, venue fee + slippage 0.25%/side on Gate) shown as information only. Labelled **Unvalidated**: the rule was selected on BTC.
- `/api/extreme` response gains `holdings[]` (additive). Signal rule for BTC unchanged.

## 6.2.0 — 2026-12-20
Added
- **Extreme** strategy panel (UI) and `GET /api/extreme`: BTC 100-day trend filter (spot long/cash; aggressive perp long/short variant). Fails closed (502) on stale, gapped or short BTC daily data.
- Portfolio strategy engine `lib/strategies/extreme.ts` shared by research and production; research search and torture scripts in `research/strategies/`.
- Evidence: `docs/research/EXTREME_STRATEGY.md`. 7,611 configurations tested; the in-sample momentum winner failed holdout and was rejected.

## 6.1.1 — 2026-12-20
Fixed
- Production never used Binance USD-M: Vercel `iad1` (US) receives HTTP 451. Functions now run in `hnd1` (`vercel.json` `regions`). Perp holdings ZEREBRO/EVAA now come from Binance USD-M when available.

## 6.1.0 — 2026-12-20 (UI label 4.2)
Added
- Pinned holdings `ZEREBROUSDT`, `EVAAUSDT` (env `HOLDINGS` overrides; empty disables). Always deep-scanned in every requested market; bypass candidate selection only, never validation.
- Gate spot adapter (`lib/market/gate-spot.ts`) used only for holdings not listed on Binance spot.
- Perp holdings missing from the selected provider are loaded from Gate USDT perps and labelled in `candidateReasons`.
- `ScanResult.holding`; `PriceValidationStatus` `GATE_ONLY`; `PriceSource` `gate_ticker` (additive).
- UI: title "Crypto Scanner 4.2", Holding badge, "Spot · Gate" badge, "Holdings only" filter.
Changed
- Spot cost model uses venue pair fee when provided (Gate spot 0.20%); Binance spot unchanged at 0.10%.
- Holdings not organically selected are excluded from breadth samples.
Unchanged
- Signal formulas, weights, thresholds (`SIGNAL_VERSION` v6.0.0).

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
