# Backtest methodology and results

## Method
- Native 15m/1h/4h candles (spot: Binance; perps: Gate USDT). No resampling, no substitution.
- At each scan time (step N hours) every timeframe is sliced to candles closed at or before that time; the production engine (`scanSymbol` / `scanPerpetual`) is called. No-lookahead unit-tested (`tests/unit/runner.test.ts`).
- Entries: LIMIT fills only when a later bar touches entry; MARKET fills next bar open; `fillDelayBars` stress.
- Exits: stop/target; gap-through → exit at bar open; stop+target same bar → STOP_FIRST (collision flagged; stress variant).
- Costs: fees per side (spot 0.10%, perps 0.05%), slippage 0.05%, historical funding at settlement times signed by side.
- Portfolio: risk % per trade from current equity, unleveraged notional ≤ free equity, one position per instrument, max positions, optional drawdown halt.
- Splits: TRAIN / VALIDATION / TEST_HOLDOUT with purge; 4 walk-forward folds. **No parameters fitted**; splits test stability only.
- Stats: net expectancy/trade, seeded bootstrap 95% CI, net R, PF, max DD, daily Sharpe/Sortino (√365), per-trade Sharpe, t-stat, sample-size warnings.
- Baselines: EMA-trend rule, equal-weight buy-and-hold, BTC buy-and-hold, cash. Ablations: drop each evidence family (weights renormalized).

## Commands
```
npm run backtest -- --market spot --symbols BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,DOGEUSDT,ADAUSDT,LINKUSDT,AVAXUSDT,DOTUSDT --days 365 --stepHours 12
npm run backtest -- --market futures --provider gate --symbols <same> --days 100 --stepHours 8
```
Artifacts (gitignored): `research/artifacts/2026-12-19_v6.0.0_spot_6e79d8995eea826d.*`, `2026-12-19_v6.0.0_futures_3daefdf84b041851.*` (commit `0c849ed`).

## Results — spot, 365 d to 2026-12-19, 10 majors, step 12 h
| Variant | Trades | Win | Net/trade | 95% CI | Net R | PF | Max DD | Return |
|---|---|---|---|---|---|---|---|---|
| all | 374 | 28.1% | −0.477% | [−0.700, −0.242] | −0.441 | 0.61 | 53.8% | −53.5% |

- Splits net/trade: TRAIN −0.79%, VALIDATION +0.25%, TEST_HOLDOUT −1.14%.
- Stress: 2× costs −0.78%; delayed fill −0.49%.
- Baselines: EMA-trend −0.41%/trade (return −62%); B&H equal-weight −43.9%; B&H BTC −40.1%.
- Gross −0.178%/trade; costs ≈ 0.30%/trade vs median stop 1.26% (≈ 0.25–0.3R).
- Folds: −1.18 / −0.77 / +0.11 / −1.03 %. Setups: LSR 334 (−0.44%), BREAKOUT 41 (−0.75%).
- Ablations all negative; best `without_structure` −0.19% (CI includes 0).

## Results — USDT perps (Gate), 100 d to 2026-12-19, step 8 h
| Variant | Trades | Win | Net/trade | 95% CI | Net R | PF | Max DD | Return |
|---|---|---|---|---|---|---|---|---|
| all | 379 | 34.0% | −0.129% | [−0.403, 0.143] | −0.065 | 0.90 | 21.4% | −18.5% |
| TRAIN | 264 | 39.4% | +0.119% | [−0.198, 0.440] | 0.079 | 1.11 | 13.1% | −11.5% |
| VALIDATION | 41 | 26.8% | −0.519% | [−1.662, 0.679] | −0.400 | 0.73 | 6.0% | +1.7% |
| TEST_HOLDOUT | 66 | 21.2% | −0.557% | [−1.072, −0.018] | −0.315 | 0.56 | 12.9% | −10.8% |
| 2× costs | 379 | 34.0% | −0.329% | [−0.602, −0.056] | −0.215 | 0.76 | 28.9% | −27.4% |
| delayed fill 2 bars | 378 | 33.6% | −0.332% | [−0.588, −0.080] | −0.153 | 0.72 | 26.0% | −26.0% |
| EMA-trend baseline | 1650 | 50.2% | **+0.282%** | [0.144, 0.422] | 0.169 | 1.23 | 7.2% | +27.8% |
| B&H equal-weight | | | | | | | | −36.7% |
| B&H BTC | | | | | | | | −41.4% |
- Folds: −0.43 / +0.69 / −0.22 / −1.05 %.

## Verdict
- No evidence of positive net edge in either market. Spot CI excludes zero (negative). Perp holdout CI excludes zero (negative).
- A simple EMA-trend baseline beat the scanner on perps over this window; on spot both lost.
- Results are short-window, 10-symbol, survivorship-biased. Not a promise of future performance.

## Limitations
- Present-day symbol lists (survivorship bias). Gate perps limited to ~104 d of 15m history.
- Equity marked at exits only. No leverage/liquidation. No order-book depth model.
