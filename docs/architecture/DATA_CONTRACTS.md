# Data contracts

## `GET /api/scan`
Params: `market` = `spot` (default) | `futures` | `combined`; `limit` 20–100 per market (default 60; combined 40 per market; Gate perps capped at 60) (6.7.0; was 20–35, default 25/20); `futuresProvider` = `auto` | `binance` | `gate` (default env `FUTURES_PROVIDER` or `auto`).

Status: 200 ok (possibly degraded) · 400 bad params · 429 rate limited · 502 required source failed · 500 unexpected (generic body).

Body (`ScanResponseBody`, `schemaVersion: 2`, `signalVersion: "v6.0.0"`):
`market, scannedAt, durationMs, candidateUniverseCount, futuresUniverseCount, deepScanCount, successfulScanCount, failedScanCount, sourceHealth, futuresProvider, announcements, breadth, marketContext{btc,eth}, symbolCount, candidateCount, failures[], failureDetails[{symbol,marketType,category,message}], funnel{spot,futures}, requestStats{total,retries,bySource,budget}, btcRegime{aboveSma100,close,sma100,asOf}|null, results[]`.
- `sourceHealth.tokenizedStocks` (6.10.0, additive): `ok` / `degraded` (built-in list in use) / `not_configured`.
- `derivatives.fundingIntervalHours` (6.10.0): `null` when unknown; `missing[]` then holds "funding interval".
- `btcRegime` (v6.9.0, additive): BTC daily close vs 100-day SMA from completed days; `null` when unavailable or when spot is not scanned. `sourceHealth.btcDaily`: `ok` / `failed` (spot signals blocked, fail closed) / `not_configured` (futures only).

Backward compatibility: v5 fields kept (`symbolCount`, `candidateCount`, `failures`, `results[].qualityScore/tier/setup/plan`). Additive only.

## `ScanResult` (additions in v6, all optional → additive)
- `instrument {exchange, marketType, symbol, nativeSymbol, key}`, `marketType`, `direction` LONG|SHORT|NEUTRAL, `lifecycle` CANDIDATE|WATCH|WAITING_ENTRY|TRIGGERED|INVALIDATED.
- `setup.evidenceDetail[]`: `{family, score, weight, contribution, status OK|PARTIAL|MISSING, note, group}`; `setup.evidenceCoverage` (core families present / 5); `setup.experimental`; `setup.scoreExplanation`; `setup.warnings[]`, `setup.blockers[]`.
- Plan: existing `entry`, `stopLoss`, `takeProfit1/2`, gross `riskRewardT1/T2` + new `stopBasis`, `targetBasis`, `netRiskRewardT1`, `costs` (fees, slippage, expected funding).
- `derivatives` (perps): funding, mark/index basis, last/mark divergence, spot-perp premium, OI 4h/24h change, interpretations, `missing[]`.
- `holding` (pinned holding, 6.1.0). Gate-only spot holdings: `instrument.exchange: GATE`, `priceSource: gate_ticker`, `priceValidationStatus: GATE_ONLY` (no independent cross-check → `DEGRADED_DATA` if otherwise actionable; rejected if Gate spot diverges > 3% from its perpetual).
- `structure` (6.6.0, read-only): the 4h structure the engine evaluated, in real prices. `{ timeframe "4h", deviationPct 2.5, breakMode "close", analysisSide LONG|SHORT, trend up|down|range, event BOS_BULLISH|BOS_BEARISH|CHOCH_BULLISH|CHOCH_BEARISH|NONE, eventLevel|null, eventTime|null, pivots[≤8]{ type high|low, price, time, confirmedTime }, liquidity[≤3 below + ≤3 above price, ascending]{ side buy_side|sell_side, level, touches, swept, sweptTime|null, reclaimed, reclaimedTime|null } }`. Built from the same pivots/zones used for scoring (`lib/structure-summary.ts`); SHORT analyses (reciprocal view) are mapped back (high↔low, buy↔sell side, bullish↔bearish). Times are completed-candle close times. Never feeds back into the signal. Applies to pinned holdings too.
- `volatility`, `relativeStrength`, `signalVersion`, `signalId` (FNV hash), `signalTime`, `alternative` (other direction: setup, score, tier).

## Semantics
- `qualityScore` 0–100 is a rank of evidence quality. **Not a probability of profit.**
- Tiers: S ≥ 80, A ≥ 68, B ≥ 55 (unchanged from v5). Experimental setups capped at B.
- Spot results are always LONG or NEUTRAL. Requesting SHORT on spot throws.
- Perps: both directions evaluated; if both actionable → NEUTRAL + WATCH + conflict warning.
- Missing evidence is never positive: BTC context 0.4, funding 0.4 (below neutral 0.5); ≥ 2 core families MISSING → blocker.

## Research artifact
`research/artifacts/<date>_<signalVersion>_<market>_<hash>.{json,md}`: commit, period, params, seed, per-series SHA-256, production variant + splits + folds, stress, baselines, ablations, limitations.

## `GET /api/extreme` (6.2.0)
200: `{ version, asOf, btcClose, sma100, distancePct, spot{state LONG|CASH, since, daysInState}, perp{state LONG|SHORT, since, daysInState}, recentSwitches[], nextDecision, evidence, holdings[] }`. `holdings[]` (6.3.0): `{ symbol, ok: true, venue BINANCE|GATE, asOf, close, sma100, distancePct, spot, perp, recentSwitches, nextDecision, history|null }` or `{ symbol, ok: false, error }` (stale/gapped/short/unavailable, per holding). `history` = in-sample replay `{ days, from, ruleReturn, ruleMaxDrawdown, holdReturn, holdMaxDrawdown, tradeCost }`; unvalidated, informational. 502 `{ error }` when BTC daily data is stale (> 2 days), gapped or shorter than 102 days. 429 when rate limited (20/min/instance).

## `GET /api/holdings` (6.8.0)
Same body as `/api/scan` (`market: "combined"`), but only pinned holdings are deep-scanned in spot and USDT perps (`runScan(..., { holdingsOnly: true })`). Per-symbol results are identical to `/api/scan` for the same inputs (same engine, validation and BTC context; breadth is computed after analysis). Holdings not listed in a market appear in `failureDetails`. 502 when a required source fails (fail closed, as `/api/scan`). 429 rate limited (10/min/instance). Used by the Holdings view only.

## `GET /api/candles` (6.5.0)
Query: `symbol` (`^[A-Z0-9]{1,24}USDT$`), `market` spot|futures, `exchange` BINANCE|GATE, `interval` 15m|1h|4h, `limit` 20..500. 200: `{ symbol, market, exchange, interval, candles[[openTime, open, high, low, close, volume]], gaps, completedOnly: true, fetchedAt }` (completed candles only; reuses scan adapters). 400 `{ error }` invalid params. 502 `{ error }` upstream failure or invalid data. 429 rate limited (60/min/instance). `Cache-Control: public, max-age=30`. Chart only; never used by signals.

## `GET /api/carry` (6.4.0)
200: `{ version, asOf, rows[{ symbol, ok, source BINANCE|GATE, on, stateKnown, since, lastDay, lastDayFunding, avg7d } | { symbol, ok:false, error }], picks[], evidence, failed[] }`. 502 `{ error }` when fewer than half of the 25 perps have valid funding. 429 rate limited. Funding is context for a market-neutral carry idea; it never creates a scan signal.
