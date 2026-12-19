# Repository benchmark

Method: shallow public git clones (read-only) on 2026-12-19; code/docs inspected. **No code copied.** Ideas only, re-implemented independently.

| Repo | Commit | License | Stack | Relevant strengths | Weaknesses | Adopted (idea only) |
|---|---|---|---|---|---|---|
| Acekiller88/crypto-signal-scanner | 431c79b | MIT | Python stdlib, GH Actions cron, static dashboard | Cost model in R (fees + signed funding), gross vs net R kept separate, AMBIGUOUS same-bar outcomes, moving-block bootstrap, Wilson CI, explicit note that Binance hostnames fail together on 451 and Bybit fallback | Binance-centric; committed JSON data snapshots; cron-only | Net R beside gross; collision flag; documenting 451 + different-company fallback (Gate) |
| trend-scan/trend-scan.github.io | 739fb1d | MIT | Vite static site + GH Actions + Cloudflare Workers | Snapshot-first architecture; honest OOS write-up in code (STRONG inverted OOS; refusal to fit on OOS); funding z-score; ablation charts | Daily horizon, macro/tradfi scope, external worker infra | Holdout discipline (no selection on holdout); ablation reporting |
| SeanG317/altcoin-scanner | 294ff11 | **None found** | Python/pandas, Bybit, optional ML filter | Risk-normalized stops/targets, simple breakout features | No costs, no funding, fixed −1R (ignores gaps), no license | Nothing (no license); serves as counter-example for gap/cost handling |
| freqtrade/freqtrade (docs only) | 748c050 | GPL-3.0 | Python trading bot | Documented backtest assumptions, lookahead-analysis and recursive-analysis tools, caution that p-values are optimistic under non-iid trades | Execution bot (out of scope); GPL | Assumptions section in methodology; no-lookahead test; iid caveat on CIs. No code. |
| tradingview/lightweight-charts | f095ffc | Apache-2.0 | TS canvas charts | Small, performant OHLC charts | Adds ~40 kB+ dependency; attribution requirement | **Not adopted** this round (UI shows evidence tables; charts deferred — see priorities) |
