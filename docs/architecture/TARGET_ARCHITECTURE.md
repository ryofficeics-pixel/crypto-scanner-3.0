# Target architecture (v6)

Constraint: stateless Vercel serverless + static UI. No DB, Redis, queue, worker, WebSocket, paid API, keys, or execution path.

```
Browser (app/page.tsx)
  └─ GET /api/scan?market=spot|futures|combined
       └─ runScan()  [AsyncLocalStorage telemetry: request count, retries, budget 150 + 6×limit×markets]
            ├─ Spot universe: Binance spot 24h tickers → funnel (liquidity, stable/leveraged exclusion, explorers) → exchangeInfo (candidates only)
            ├─ Perp universe: provider auto (Binance USD-M → Gate USDT) → contracts + tickers (last/mark/index, funding, fees)
            ├─ Optional: Gate spot cross-check, announcements
            ├─ Deep scan (concurrency 6): completed 15m/1h/4h candles (+ OI/funding history for perps)
            ├─ Analytics: volatility/liquidity, RS vs BTC, breadth + regime
            ├─ Engine: scanSymbol (spot, LONG only) | scanPerpetual (LONG + SHORT via reciprocal mirror)
            └─ Response (schemaVersion 2): results, failures, sourceHealth, funnel, breadth, requestStats
Research (local / manual GH Action)
  └─ scripts/backtest.ts → research/backtest/{data,runner,simulator,metrics}.ts → research/artifacts/*.json|md
```

Decisions
- Instrument identity `exchange:marketType:symbol`; spot and perp never merged.
- One perp provider per scan; fallback recorded, not hidden.
- SHORT logic reuses LONG logic on 1/price candles (high↔low swapped) → no duplicated rule set; plans mapped back and R:R recomputed on real prices; mirror symmetry unit-tested.
- Same engine functions used by production and research (no research-only signal code).
- Fail closed on critical data; optional sources degrade with visible status.
- Rejected: WebSockets, persistent cache, background workers, ML filter (no evidence base yet).
