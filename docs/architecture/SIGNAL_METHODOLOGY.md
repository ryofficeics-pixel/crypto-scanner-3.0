# Signal methodology (v6.1.1)

v6.1.1 changes inputs only: real funding intervals on Binance USD-M, and a universe without dead pairs, tokenized stocks or non-crypto contracts. Rules, weights and thresholds equal v6.1.0. Backtests take the interval from settlement history and a fixed symbol list, so the published results are not affected.

Pipeline per instrument
1. Validate data: completed candles only, sanitized (no open/duplicate/out-of-order), gap count, finite prices, price cross-check (spot: Gate ≤ 3%; perps: last vs mark ≤ 2%).
2. Evidence families (0–1): structure, trend, momentum, participation, meanReversion, derivatives, marketContext. Each with status OK/PARTIAL/MISSING.
3. Setup classification (first match): TREND_PULLBACK, BREAKOUT_CONTINUATION, LIQUIDITY_SWEEP_REVERSAL, MEAN_REVERSION, EARLY_MOMENTUM, VOLATILITY_EXPANSION (experimental, lowest precedence), NEW_LISTING, NO_VALID_SETUP.
3a. Market rules (`lib/scoring.ts` `V610_RULES`, research override via `rules`):
   - Spot: BTC regime gate. LONG blocked when BTC's last completed daily close ≤ its 100-day SMA, or when the regime is unavailable (fewer than 100 complete days, a gap, non-finite prices, or a last close older than 2 days). Source: Binance spot 1d klines (`lib/analytics/btc-regime.ts`).
   - Perps: LSR recency. A sell-side sweep counts for structure evidence, setup classification and the structural stop only if it was reclaimed within the last 6 completed 4h bars and price is still above the swept level. The raw zones are still reported in the structure summary.
   - `V600_RULES` reproduce v6.0.0.
4. Weighted score with setup-specific weights (`lib/scoring.ts` `WEIGHTS`, unchanged from v5 for existing setups).
5. Plan: structure-based stop (`stopBasis`) and target (`targetBasis`); plan must be ordered and finite or result is blocked.
6. Costs: spot taker 0.10%/side; perps provider taker or 0.05%/side; slippage max(0.05%, half spread); expected funding signed by side over 24h holding (received funding not credited). Net R:R reported beside gross.
7. Tier + lifecycle + warnings.

Direction
- Spot: LONG only.
- Perps: LONG on raw candles, SHORT on reciprocal-price candles (1/p; high↔low). Funding/OI interpretation is side-aware (e.g. crowded positive funding is a headwind for LONG, tailwind-but-squeeze-risk for SHORT).

Market context
- Breadth: % of scanned sample above 4h EMA20/50/200, advancers, dispersion.
- Regime: HIGH_VOL / BULLISH_TREND / BEARISH_TREND / LOW_VOL / RANGE / MIXED / UNKNOWN (thresholds in `lib/analytics/breadth.ts`).
- Relative strength vs BTC only on aligned close times.

Evidence status (research)
- Spot 365d and futures 100d backtests show **no positive net edge** (see BACKTEST_METHODOLOGY). Scores are research rankings only.
- v6.1.0 (docs/research/SIGNAL_RULES_V61.md, 4 years, pre-registered): spot −0.383 → −0.330 %/trade (still negative); perps −0.209 → −0.058 %/trade (CI includes zero). Perp LSR share 90% → 7%. Spot LSR share is still 88%: the recency rule worsened spot out-of-sample, so it was not adopted there.
