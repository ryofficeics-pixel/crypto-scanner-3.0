# Spot edge experiment v6.2 (pre-registered 2026-12-20)

Written before any result was computed. Parameters are fixed; no tuning after results.

## Goal
Spot under v6.1.0 (BTC SMA100 gate) still loses money: −0.330 %/trade over 4 years, and VALIDATION and HOLDOUT are both negative (docs/research/SIGNAL_RULES_V61.md). The question is whether any simple, a-priori rule makes spot **non-negative out of sample**.

## Base
Production v6.1.0 spot rules (BTC gate on, LSR recency off). Same data, splits, costs and simulator as v6.1:
- Binance spot, 15m 2022-09 → 2026-11, 10 majors.
- Decisions every 12 h.
- Fee 0.1 %/side + 0.05 % slippage.
- Chronological splits 60/20/20.

## Hypotheses (fixed)
Filters apply to the decisions the base produces. Exits change only the target given to the simulator.
- **S1: top tier.** Trade only tier S or A. Rationale: if the score ranks quality, the top tiers should do better.
- **S2: cost-aware R:R.** Trade only when net R:R to TP1 is ≥ 2.0 after costs. Rationale: a ~0.3 % round trip eats small targets.
- **S3: relative strength.** Trade only when the 7-day return beats BTC's (`relativeStrength.vsBenchmark.d7 > 0`, aligned windows only; missing → no trade). Rationale: cross-sectional momentum.
- **S4: wider target.** Target = entry + 3 × (entry − stop) instead of TP1. Stop and max hold (14 d) unchanged. Rationale: let winners pay for costs.
- **S3+S4** and **S2+S3** combined.

Six variants, so multiple testing applies: a pass is weak evidence, not proof.

Not tested, because the v6.1 results already showed them: setup-specific picks such as "fresh LSR only" (+0.36, n=33) or "mean reversion only". Choosing those would be data snooping.

## Adoption rule (all required)
- B1: net expectancy per trade > 0 in **VALIDATION and TEST_HOLDOUT**, and over the whole period.
- B2: ≥ 30 filled trades in TEST_HOLDOUT.
- B3: double-cost stress is reported. It is not required to be positive, but a negative value is disclosed.
- If several variants pass, take the highest VALIDATION expectancy (fixed now). On a tie, take fewer trades.
- If none pass, spot stays v6.1.0 and this file records the failure. A negative result is never hidden.

## Results (2022-12 → 2026-11)
Net expectancy in % per trade after costs. Artifact: `research/artifacts/spot-edge-experiment.json`.

| Variant | n | ALL [95% CI] | VALIDATION (n) | TEST_HOLDOUT (n) | 2× costs | Folds 1–4 |
|---|---|---|---|---|---|---|
| v6.1.0 base | 1236 | −0.330 [−0.490, −0.172] | −0.119 (294) | −0.171 (177) | −0.630 | −0.51 −0.36 −0.23 −0.17 |
| S1 top tier | 798 | −0.307 [−0.480, −0.124] | −0.100 (194) | +0.075 (101) | −0.607 | −0.63 −0.33 −0.19 +0.08 |
| S2 net R:R ≥ 2 | 191 | −0.473 [−0.856, −0.098] | +0.283 (41) | −0.520 (33) | −0.772 | −0.54 −0.84 0.00 −0.52 |
| S3 RS 7d > 0 | 681 | −0.327 [−0.573, −0.070] | −0.034 (189) | −0.172 (95) | −0.626 | −0.76 −0.28 −0.13 −0.17 |
| S4 target 3R | 1236 | −0.243 [−0.440, −0.035] | +0.134 (294) | −0.087 (177) | −0.542 | −0.48 −0.25 −0.12 −0.09 |
| S3+S4 | 681 | −0.132 [−0.448, +0.200] | +0.343 (189) | +0.087 (95) | −0.432 | −0.81 −0.07 +0.20 +0.09 |
| S2+S3 | 76 | −0.181 [−0.964, +0.701] | +1.723 (19) | −0.274 (16) | −0.481 | −1.06 −1.18 +1.41 −0.27 |

**No variant passes B1.** Every whole-period expectancy is negative, so spot stays v6.1.0.
- S3+S4 is the only variant positive in both VALIDATION and HOLDOUT. Its whole period is still negative because of the 2022–2023 fold (−0.81).
- Costs dominate: 2× costs makes every variant clearly negative.

## Confirmation test (pre-registered 2026-12-20, after the results above, before any new data was loaded)
The search above picked S3+S4 as the leading candidate, which inflates its numbers. It is now tested once, unchanged, on data none of the variants have seen:
- Binance spot 15m, **2019-01 → 2022-08**, same 10 symbols. Symbols enter when their history allows: SOL, AVAX and DOT only from 2020.
- Same costs, simulator, 12 h step and 120-day warmup.
- **C1:** S3+S4 net expectancy > 0 over the whole fresh period, with ≥ 100 filled trades.
- **C2:** S3+S4 beats the v6.1.0 base on the same fresh data.
- Both pass → S3+S4 becomes a candidate for spot, disclosed as found by search. Otherwise it is rejected and spot stays negative.

### Confirmation result (2019-01 → 2022-08)
| Variant | n | ALL [95% CI] | 2× costs | Folds 1–4 |
|---|---|---|---|---|
| v6.1.0 base | 127 | +0.125 [−0.421, +0.669] | −0.175 | 0.00 +0.75 −0.68 −0.16 |
| S3+S4 | 62 | +0.279 [−1.054, +1.642] | −0.022 | 0.00 +2.79 −1.01 −1.38 |

- **C1 fails:** only 62 filled trades, below the required 100.
- The positive average comes from one fold (early 2021 bull market). The 2021–2022 folds are −1.01 and −1.38.
- Few trades because Binance's 2019–2020 history has maintenance gaps (20 gaps in BTC 15m). Each gap makes that day incomplete, so the BTC gate fails closed for the following 100 days. This is intended behaviour, not a data fix.
- **S3+S4 rejected. Spot stays v6.1.0, and spot expectancy stays negative.**

## Conclusion
- Over seven pre-registered spot variants plus one confirmation, no filter or exit made the scanner's short-horizon spot trades non-negative after costs.
- The binding constraint is cost: about 0.3 % per round trip against small average moves. Doubling costs makes every variant clearly negative.
- What has held up in spot is the separate daily-horizon BTC trend rule (`docs/research/EXTREME_STRATEGY.md`, Research → Extreme), not the scanner's setups.
- Holding cash (0 %) beats every scanner variant tested.
