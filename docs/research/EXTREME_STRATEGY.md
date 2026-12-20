# Extreme strategy: research record

UI label "Extreme" was requested by the user. The selected rule is intentionally simple: every complex candidate that won in-sample failed the unseen holdout.

## Selected rule (`extreme-1.0.0`)
- **Spot:** hold BTC while the daily close is above its 100-day simple moving average; otherwise cash.
- **Aggressive perp variant:** long above, short below the same line.
- Decision at the daily close (00:00 UTC), execution at the next daily open. About 12 switches per year.
- Code: `lib/strategies/extreme.ts` (engine, shared by research and production), `lib/strategies/extreme-live.ts`, `GET /api/extreme`.

## Data
- Binance spot daily candles, 2017-08 to 2026-12-19, 154 USDT pairs: top 80 by current volume plus 74 older or **delisted** majors (LUNA, FTT, SRM, WAVES, OMG, EOS, XMR, MATIC, FTM, MKR, HNT, ANC, BTT, NANO, …) to reduce survivorship bias.
- Excluded: stablecoins (incl. UST), gold tokens (XAUT, PAXG), tokenized equities, RWUSD.
- Universe at each decision is point-in-time: pairs with ≥ 60 days of continuous history, ranked by trailing 30-day average quote volume.
- A held pair whose next open is missing (delisting) exits at its last close. No prices are filled.

## Protocol (fixed in code before results: `research/strategies/search.ts`)
1. Evaluate every configuration on TRAIN (2018-07-01 to 2022-12-31).
2. Candidates = top 25 by TRAIN Sharpe.
3. Pick = best VALIDATION Sharpe (2023-01-01 to 2024-06-30) among candidates.
4. HOLDOUT (2024-07-01 to 2026-12-19) reported once; Deflated Sharpe Ratio for the number of trials.

Grid families: cross-sectional momentum (XSMOM), per-asset trend (TREND), short-term reversal, BTC trend, equal weight. Variants: universe 20 or 40, lookback, skip, holdings, rebalance, absolute-momentum filter, BTC regime filter, inverse-vol weights, long/short. 2,543 spot and 5,068 perp configurations.

Costs: spot 0.10% fee + 0.05% slippage per side; perps 0.05% + 0.05% and 0.03%/day funding on longs (shorts never credited).

## Results
| Strategy | Train Sharpe / CAGR / MaxDD | Validation | Holdout |
|---|---|---|---|
| Protocol pick: XSMOM top-10 of 40, 30d (skip 1), 3-day rebalance, abs filter, BTC>SMA100 | 1.95 / +185% / 39% | 0.95 / +53% / 47% | **0.24 / −2.5% / 54%** |
| Same pick, perp mode | 1.90 / +175% / 40% | 0.87 / +45% / 48% | 0.18 / −5.6% / 56% |
| **BTC > SMA100, long/cash (selected)** | 1.19 / +58% / 39% | 1.49 / +77% / 27% | **0.55 / +12.1% / 25%** |
| BTC > SMA100, perp long/short (variant) | 0.86 / +44% / 64% | 0.57 / +18% / 46% | 0.58 / +17.9% / 39% |
| BTC > SMA50 / SMA150 / SMA200 (neighbours) | 1.07 / 1.13 / 0.80 | 2.14 / 1.68 / 1.72 | 0.73 / 0.36 / 0.18 |
| BTC buy & hold | 0.66 / +24% / 77% | 2.06 / +139% / 20% | −0.04 / −12.2% / 65% |
| Equal-weight top-20, weekly | 0.40 / −8% / 87% | 0.87 / +43% / 47% | −0.24 / −34.1% / 84% |

Torture tests (`research/strategies/torture.ts`):
- Deflated Sharpe of the protocol pick: 0.86 (spot, 2,543 trials) and 0.62 (perp, 5,068 trials). Below 0.95: not significant after multiple testing.
- Pick by calendar year: 2020 +859%, 2021 +1,167%, then 2024 −22.5%, 2025 −15.3%, 2026 −20.5%. The edge was the 2020–2021 altcoin bubble.
- Walk-forward re-selection (best trailing 3-year Sharpe, traded next year): 2021 +8,333%, 2022 −45.7%, 2023 +4.0%, 2024 −5.5%, 2025 −18.7%, 2026 +13.6%. The search procedure does not generalize outside bubbles.
- Without the BTC filter the pick loses 34.6%/yr on holdout: the regime filter carries the result.
- BTC SMA100 long/cash: 2× costs holdout Sharpe 0.47; 7-day rebalance 0.53; 3-day rebalance 0.28 (whipsaw sensitivity).

## Why BTC SMA100
- Chosen within its family by TRAIN Sharpe (SMA100 best of 50/100/150/200), not by holdout.
- Positive Sharpe in all three periods. Neighbouring lookbacks are all positive on holdout.
- One parameter, about 12 trades/yr, low cost sensitivity.

## Holdings (6.3.0, unvalidated)
- Pinned holdings (`HOLDINGS`, default ZEREBRO, EVAA) get the same SMA100 rule; nothing re-tuned per coin.
- Source: Binance spot daily, else Gate spot daily. ZEREBRO ~750 days, EVAA ~445 days of history.
- In-sample replay at 2026-12-20 (Gate, 0.25%/side): ZEREBRO rule −77% (MaxDD 87%) vs hold −19% (MaxDD 92%); EVAA rule −82% (MaxDD 97%) vs hold −42% (MaxDD 97%). The rule **underperformed** holding on both: thin, gap-prone small caps whipsaw a 100-day filter. Shown in the UI as-is; treat holding states as context, not edge.

## Limitations (read before use)
- Holdout Sharpe 0.55 over ~2.5 years is modest; a confidence interval would include zero edge.
- Final choice between families was made after seeing holdout results of the protocol pick: mild selection bias.
- Trend filters lag: whipsaws in ranges (2026-04: three switches in five days).
- Perp funding approximated as constant; real funding varies and can be negative.
- Research decision support only. Not an order instruction.

Reproduce: download data with the commands in this doc's history, then
`npx tsx research/strategies/search.ts daily.json --mode spot|perp` and `npx tsx research/strategies/torture.ts daily.json`.
