# Signal rules v6.1 experiment (pre-registered 2026-12-20)

Written before any result was computed. Parameters below are fixed; no tuning after results.

## Problem
v6.0.0 backtests (1 year, 2025-12 → 2026-12): spot net −0.477%/trade, perps −0.129%/trade; 89% of trades are `LIQUIDITY_SWEEP_REVERSAL` (LSR).

## Diagnosis (code, not data)
`LIQUIDITY_SWEEP_REVERSAL` fires when *any* sell-side pool in the 250×4h window (~41 days) was swept and reclaimed, at any time, even if price has since fallen back below it. The same stale sweep sets structure evidence to 0.95. LSR is checked first, so it absorbs most setups.

## Hypotheses (fixed)
- **H1 — LSR recency:** a sweep counts only if reclaimed within the last **6** completed 4h candles (24 h) and price is still above the swept level. Applies to setup classification, structure evidence and the structural stop. Rationale: a reversal must be fresh. 6 bars chosen a priori (one day), not fitted.
- **H2 — BTC regime gate:** LONG only when BTC's last completed daily close > its 100-day SMA; SHORT only when below; unavailable regime blocks (fail closed). Rule previously validated on BTC 2018–2026 (`docs/research/EXTREME_STRATEGY.md`), not on this dataset.
- **H1+H2** combined.

## Data
Binance public bulk data (data.binance.vision): spot and USD-M perps, 15m klines 2022-09 → 2026-11 + funding; 1h/4h aggregated from complete 15m bars (completed bars only). 10 majors (BTC ETH SOL BNB XRP DOGE ADA LINK AVAX DOT): survivorship bias present. Decisions every 12 h from 2022-12-30 (120-day warmup for SMA100). Existing simulator and costs (spot 0.1%/side fee + 0.05% slippage; perps per default futures config incl. funding).

Splits: chronological 60/20/20 → TRAIN / VALIDATION / TEST_HOLDOUT.

## Adoption rule (all required, per market)
- A1: net expectancy per trade improves vs v6.0.0 baseline on **VALIDATION and TEST_HOLDOUT**.
- A2: double-cost stress net expectancy (whole period) improves vs baseline.
- A3: ≥ 30 filled trades in TEST_HOLDOUT; otherwise "insufficient data", not adopted.
- Ties to the more conservative variant (fewer trades). If no variant passes, rules stay v6.0.0 and this file records the failure.
- Adoption bumps `SIGNAL_VERSION`; a still-negative expectancy is reported as negative, never hidden.

## Results (run 2026-12-20, `research/signals/rules-experiment.ts`)
Net expectancy in % per filled trade after costs. Artifacts: `research/artifacts/rules-experiment-{spot,perp}.json` (gitignored).

### Spot (LONG only)
| Variant | n | Win | ALL [95% CI] | TRAIN | VALIDATION | TEST_HOLDOUT (n) | 2× costs | Delayed 2 bars | PF | Max DD % | LSR share |
|---|---|---|---|---|---|---|---|---|---|---|---|
| v6.0.0 | 1987 | 30.2% | −0.383 [−0.496, −0.278] | −0.444 | −0.255 | −0.321 (327) | −0.682 | −0.399 | 0.68 | 93.2 | 90% |
| H1 | 582 | 33.8% | −0.192 [−0.377, −0.014] | −0.101 | −0.302 | −0.450 (80) | −0.492 | −0.261 | 0.81 | 40.5 | 6% |
| **H2** | 1236 | 32.9% | −0.330 [−0.490, −0.172] | −0.449 | −0.119 | −0.171 (177) | −0.630 | −0.360 | 0.75 | 78.7 | 88% |
| H1+H2 | 405 | 34.1% | −0.231 [−0.454, 0.000] | −0.179 | −0.312 | −0.335 (50) | −0.531 | −0.296 | 0.79 | 28.7 | 4% |

- H1 fails A1 (VALIDATION and HOLDOUT worse). H1+H2 fails A1 (VALIDATION worse). **H2 passes A1–A3** → adopted for spot.
- Spot stays **negative** in every split and variant. H2 only loses less. Spot LSR concentration is **not** fixed (88%): H1 removes it but makes out-of-sample results worse, so it is not adopted for spot.

### USDT perpetuals (LONG + SHORT)
| Variant | n | Win | ALL [95% CI] | TRAIN | VALIDATION | TEST_HOLDOUT (n) | 2× costs | Delayed 2 bars | PF | Max DD % | LSR share |
|---|---|---|---|---|---|---|---|---|---|---|---|
| v6.0.0 | 3553 | 32.3% | −0.209 [−0.290, −0.122] | −0.267 | −0.187 | −0.072 (743) | −0.408 | −0.220 | 0.82 | 89.8 | 90% |
| **H1** | 960 | 35.6% | −0.058 [−0.199, +0.086] | −0.152 | −0.044 | +0.185 (206) | −0.258 | −0.101 | 0.94 | 40.8 | 7% |
| H2 | 2157 | 33.9% | −0.189 [−0.306, −0.076] | −0.336 | −0.178 | +0.232 (409) | −0.389 | −0.248 | 0.84 | 79.0 | 88% |
| H1+H2 | 660 | 37.1% | −0.052 [−0.235, +0.142] | −0.239 | −0.100 | +0.593 (124) | −0.251 | −0.185 | 0.95 | 30.8 | 6% |

- All three variants pass A1–A3. **Disclosure:** the protocol did not say how to choose among several passing variants (the tie rule covers only equal results). This was decided **after** seeing results: pick the best VALIDATION expectancy (HOLDOUT is not used for selection) → **H1** adopted for perps. H1+H2 had the best HOLDOUT, but choosing it on that basis would turn the holdout into a training set.
- Perps H1: whole period still −0.058%/trade, with a CI that includes zero. The holdout gain (+0.185, CI includes zero) is **not** evidence of a positive edge. LSR share falls from 90% to 7% (Breakout continuation now 92%).

### Context and limitations
- Baselines over the same period: buy & hold equal-weight +113%, BTC buy & hold +258%, equal-weight in the holdout window −25.5%. EMA-trend: spot −0.356, perps −0.152 %/trade. No variant beats buy & hold.
- Survivorship bias: the 10 symbols are today's majors.
- 1h/4h candles were aggregated from 15m, not fetched natively.
- One decision every 12 h. No funding or OI history beyond funding rates.
- Quality scores remain rankings, not probabilities.

## Decision → `SIGNAL_VERSION` v6.1.0
- Spot: H2 (BTC daily close vs SMA100; LONG blocked below; unavailable → blocked).
- Perps: H1 (LSR only if reclaimed within 6 completed 4h bars and price still above the swept level).
- `V600_RULES` remain available to research through `RunnerConfig.rules` / `ScanOptions.rules`.
