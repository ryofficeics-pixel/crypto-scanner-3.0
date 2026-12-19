# Signal methodology (v6.0.0)

Pipeline per instrument
1. Validate data: completed candles only, sanitized (no open/duplicate/out-of-order), gap count, finite prices, price cross-check (spot: Gate ≤ 3%; perps: last vs mark ≤ 2%).
2. Evidence families (0–1): structure, trend, momentum, participation, meanReversion, derivatives, marketContext. Each with status OK/PARTIAL/MISSING.
3. Setup classification (first match): TREND_PULLBACK, BREAKOUT_CONTINUATION, LIQUIDITY_SWEEP_REVERSAL, MEAN_REVERSION, EARLY_MOMENTUM, VOLATILITY_EXPANSION (experimental, lowest precedence), NEW_LISTING, NO_VALID_SETUP.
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
- Known concentration: most classifications fall into LIQUIDITY_SWEEP_REVERSAL. Not retuned in this change (no silent threshold changes).
