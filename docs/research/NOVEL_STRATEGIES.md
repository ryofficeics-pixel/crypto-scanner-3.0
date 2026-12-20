# Novel strategy tests (2026-12-20)

Seven ideas, fixed parameters in `lib/strategies/novel.ts` before any result (no tuning). Same periods as Extreme: TRAIN 2018-07..2022, VALIDATION 2023..2024-06, HOLDOUT 2024-07..2026-11/12.

Winner rule (pre-registered in `research/strategies/novel.ts`): W1 Sharpe > 0 in all periods; W2 holdout Sharpe ≥ 0.55 (Extreme); W3 holdout Sharpe > 0 at 2× costs; W4 beats own baseline in validation and holdout; W5 ≥ 30 trades.

| # | Rule | Train | Validation | Holdout (Sharpe / CAGR / MaxDD) | Verdict |
|---|---|---|---|---|---|
| 1 | Funding carry: spot long + perp short when day funding ≥ 0.09%, exit < 0; max 4 × 25% | 6.60 / 7.5% / 1% | 9.12 / 5.0% / 0.3% | 1.82 / **0.4%** / 0.3% | WIN (economically tiny) |
| 2 | Short-squeeze long: 3d drop ≤ −10%, OI +15%, funding < 0; exit funding > 0 or 14d | −0.03 (2022 only) | 1.57 / 9.6% | 0.36 / 1.9% | FAIL W1,W2,W4 |
| 3 | Gate-only volume spike ≥ 5× median → hold 30d (listing front-run) | −0.11 / −32.6% | 0.70 / 27.9% | −0.47 / −51.6% / 93% | FAIL |
| 4 | Alt correlation > 0.85 → cash until < 0.6; else alt momentum | 0.59 | 0.83 | −0.42 / −47% / 93% | FAIL |
| 5 | Extreme sized min(1, 40% / 30d vol) | 1.21 / 39.4% / 31% | 1.58 / 69.2% | 0.52 / 10.4% / 24% | FAIL W2,W4 (near miss) |
| 6 | Weekend gap fade ±4% on thin volume (BTC) | 0.94 spot / 0.65 perp | 0.00 / −0.29 | −0.27 / −0.58 | FAIL |
| 7 | Top-20 alt SMA100 slots rotate into BTC trend | 0.79 | 0.95 | 0.00 / −10.6% / 56% | FAIL |

Baselines holdout: BTC hold −0.04 / −12.2%; Extreme 0.55 / 12.1% / 25%; alt momentum −0.19; alt SMA100 slots −0.13.

## Notes and disclosures
- #1 first run churned (re-ranking top 4 daily); fixed to keep held names while on. Thresholds unchanged. Holdout exposure 12%: funding rarely high since mid-2024. Not modelled: exchange risk, short-leg liquidation, intraday basis.
- #2 open-interest history (data.binance.vision metrics) starts 2021-12: train = 2022 only, 12 perps.
- #3 Gate data: 1,969 current USDT pairs (survivorship bias in the rule's favour); 432 leveraged tokens and 158 pairs with > 10× day jumps (redenomination/bad prints) dropped as untrustworthy. Signals preceded a Binance listing within 90d 2.6% of the time vs 1.2% base.
- Live: `/api/carry` (`lib/strategies/carry-live.ts`) reports the carry state for 25 perps (EOS delisted). Binance funding, Gate fallback (labelled). Per-symbol fail closed; 502 if fewer than half are available.

Reproduce: `research/strategies/novel.ts <daily.json> <perp.json>`, `research/strategies/listing.ts <gateDir> <binance_first.json> <daily.json>`.
