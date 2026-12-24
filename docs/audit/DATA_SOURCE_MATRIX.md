# Data source matrix

Reachability measured from this build environment on 2026-12-19. Vercel region results may differ.

| Source | Endpoint | Use | Critical | Reachable here | Notes |
|---|---|---|---|---|---|
| Binance spot | `data-api.binance.vision/api/v3` | Spot tickers, klines, exchangeInfo (candidates only) | Yes (spot) | Yes | Full exchangeInfo ≈ 6 MB → filtered `symbols=` |
| Gate spot | `api.gateio.ws/api/v4/spot/tickers` | Price cross-check (>3% → invalid) | No | Yes | |
| Gate spot (holdings) | `api.gateio.ws/api/v4/spot/{currency_pairs,tickers,candlesticks}` | Candles + price for pinned holdings not on Binance spot (ZEREBRO, EVAA) | Per holding | Yes | Candle row `[t, quoteVol, close, high, low, open, baseVol, closed]`; open candle dropped; pair fee 0.2% |
| Binance USD-M | `fapi.binance.com/fapi/v1` | Perp universe, klines, premium index, OI, funding | Yes (futures, if selected) | **No — HTTP 451** (build env and Vercel `iad1`); **Yes** from Vercel `hnd1` | Geo-restricted for US IPs; not retried. Production pinned to `hnd1` |
| Gate USDT perps | `api.gateio.ws/api/v4/futures/usdt` | Perp universe, klines, contract stats (OI USD), funding history | Yes (futures fallback) | Yes | Candle `v` = contracts (× quanto_multiplier = base), `sum` = quote volume; open candle filtered; max 10,000 points/interval |
| Binance product tags | `www.binance.com/bapi/asset/v2/public/asset-service/product/get-products` | Tokenized-stock tags (6.10.0) | No (built-in list as fallback) | Yes | Undocumented website endpoint |
| Bybit | `api.bybit.com` | — | — | No — HTTP 403 | Not integrated |
| Binance announcements | `www.binance.com/bapi/...` | New-listing context | No | Failed | Optional |

Rules
- One perp provider per scan (`auto`: Binance → Gate). Provider recorded in `futuresProvider` and `sourceHealth`.
- No API keys. No private endpoints.
- Missing/invalid critical data → fail closed (HTTP 502 for required overview; per-symbol failure otherwise).
- Last vs mark divergence > 2% → `PRICE_MISMATCH` (invalid). Missing mark → `MARK_UNAVAILABLE`.
