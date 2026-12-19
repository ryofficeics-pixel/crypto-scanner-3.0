# Research workflow

The live scanner remains serverless. Research runs locally or in the manual GitHub Actions workflow.

Run a baseline:

```powershell
npm run backtest -- --symbols=BTCUSDT,ETHUSDT,SOLUSDT --days=180
```

The runner downloads native Binance 15m, 1h, and 4h candles. It never substitutes 1h data for 15m or reconstructs 4h bars. At each historical scan time, it slices every timeframe to completed candles at or before that time and calls the same indicator, structure, setup, and scoring functions as production.

Limit orders remain unfilled until a later candle touches the entry. The default collision rule is `STOP_FIRST`. Fees and adverse slippage are included in net results. Portfolio simulation limits concurrent positions and sizes each accepted trade from current equity.

The configured symbol list is gated by first available candle, so a symbol cannot enter before it existed. A configured present-day list can still omit delisted historical symbols. Use a point-in-time symbol master or a broader archive-derived list for research intended to make universe-level claims.

Artifacts are written to `research/artifacts/` by default. The runner accepts either `--name=value` or `--name value` arguments.
Each JSON artifact records the commit, exact period, parameters, deterministic seed, and SHA-256 checksum for every symbol and timeframe. Pass an ISO timestamp with `--end` to rerun an exact historical window.

For large multi-year runs, download and checksum the monthly files from [Binance Public Data](https://github.com/binance/binance-public-data), then add a local archive adapter. Do not put downloaded market data in the application bundle.

## v6 additions

- `--market futures --provider gate|binance` runs USDT perpetuals with historical funding; SHORT signals simulated.
- Output adds TRAIN / VALIDATION / TEST_HOLDOUT splits, walk-forward folds, stress (2× costs, delayed fill, collisions), baselines (EMA trend, buy-and-hold, cash) and `--ablation` family removal.
- Methodology and latest results: `docs/research/BACKTEST_METHODOLOGY.md`.
