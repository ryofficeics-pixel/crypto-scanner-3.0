# Rust decision — 2026-12-24

**Production: NO-GO. Optimized TypeScript adopted instead.** `rust-engine/` stays as an isolated experiment; the app never loads it.

Why
- Scans are network-bound: 5–7 s wall, of which the engine is now ~0.16 s (60 perps, warm). WASM would save ~0.09 s, about 1%.
- ~80% of engine CPU was one npm package (`technicalindicators`: generators + linked lists). Replacing it in TypeScript removed 95% of indicator time with bit-identical output.
- No WebSocket feed exists and project rules forbid adding one. No client-side compute exists: the UI never recomputes scores.
- A second engine would have to be kept bit-identical on every `SIGNAL_VERSION` change.

## Benchmarks
Hardware: 4 vCPU Xeon 2.80 GHz, 15 GB, Linux 6.18. Node 22.24.0, rustc 1.97.0 (LTO, 1 codegen unit).
Data: real Binance spot snapshot, 2026-12-24 (703 USDT pairs × 15m/1h/4h × 251 rows; sha256 `c68718ec282247ec`) and 200 days × 10 majors (252,000 candles; `d514aea51ebce27f`). Above 703 pairs the real set is repeated. No network inside timings.
Warm median ms (3 warm-up + 9 runs; backtests 5; A: 3 runs up to 500 pairs, 1 run for 1,000+ and backtests). Shared VM: treat differences under ~15% as noise.

| Workload | A: TS 6.9.1 | B: TS now | C: Rust native, 1 thread | D: Rust WASM | B vs A | C vs B | D vs B |
|---|---|---|---|---|---|---|---|
| Parse + validate, 500 pairs | 752 | 538 | 205 | 298 | −28% | −62% | −45% |
| Indicators, 500 pairs × 3 TF | 2,118 | 105 | 17 | 51 | −95% | −83% | −52% |
| Screen 50 (JSON → decision, both sides) | 623 | 124 | 27 | 44 | −80% | −79% | −65% |
| Screen 100 | 1,135 | 273 | 54 | 121 | −76% | −80% | −55% |
| Screen 500 | 6,232 | 1,317 | 273 | 619 | −79% | −79% | −53% |
| Screen 1,000 | 11,684 | 2,682 | 632 | 1,189 | −77% | −76% | −56% |
| Screen 3,000 | 43,728 | 8,555 | 1,602 | 3,540 | −80% | −81% | −59% |
| Rank 3,000 tickers | 5.7 | 6.6 (code unchanged) | 0.15 | – | noise | −98% | – |
| Backtest decisions + fills, spot | 31,548 | 1,603 | 221 | – | −95% | −86% | – |
| Backtest decisions + fills, perp | 64,096 | 3,521 | 521 | – | −95% | −85% | – |
| Stream events, 101,700 | 317 | 288 (same code) | 178 | – | – | −38% | – |

- P95 (500 pairs): B 1,417, C 303, D 673 ms. Cold first call (100 pairs): A 1,453, B 368, C 53, D 159 ms.
- Rayon, 4 cores: backtest spot 82 ms, perp 142 ms; screen 3,000 in 779 ms.
- "Screen" flatters Rust: the port omits text output, cost model and relative strength. Parse, indicators and backtest fills are like for like in output.
- CPU: A ~150% (parallel GC), B ~110%, C/D ~100% of one core.
- Memory: Rust adds < 1 MB per workload; WASM linear memory 1.3 MB. TS adds ~1–15 MB per workload; the parse figure (~700 MB, same in A and B) is uncollected garbage with no memory pressure, not live data.
- WASM: 227 KB (76 KB brotli), 2.2 ms init. Copying `Candle[]` in costs a third of its indicator time.

Live scans (4 interleaved runs, public endpoints, Gate perps, median, fresh process incl. JIT)

| Mode | Wall before → after | CPU before → after | Requests |
|---|---|---|---|
| Spot 60 | 5.57 → 5.01 s (−10%) | 2.22 → 1.79 s (−19%) | 201 → 195 |
| Futures 60 | 7.17 → 6.94 s (within noise) | 3.24 → 1.81 s (−44%) | 265 → 257 |
| Holdings | 3.91 → 3.86 s (within noise) | 1.04 → 0.81 s (−22%) | 37 → 29 |

Streaming: one live connection, 200 most liquid pairs, `kline_1m`, 60 s: 1,017 messages (17/s). TypeScript handles ~350,000/s, Rust ~570,000/s. Reconnection, socket backpressure and freshness of a live feed were not measured: there is no feed.

## Correctness
- TS kernel vs `technicalindicators@3.1.0`: bit-identical (`tests/unit/indicator-parity.test.ts`), including warm-up, flat/monotone/spike series, RSI rounding ties and the library's stop-at-zero quirk. Mutating those branches fails the test.
- Full `scanSymbol`/`scanPerpetual` output for 703 pairs, breadth, and both backtest reports: same hash before and after (`bench/fingerprint.ts`).
- Rust vs TS: 4,431,507 fields, 0 differences, tolerance 0 (`bench/parity.ts`): parsed candles, indicators, structure, evidence, setup, score, tier, blockers, plan; also truncated, gapped, zero-volume and spiked history. Native: 367/367 trades, candidate ranking and result order identical.
- Little covered by real data: MEAN_REVERSION (5 cases). Not covered: TREND_PULLBACK, VOLATILITY_EXPANSION.

## Module classification
| Module | Decision | Reason |
|---|---|---|
| Market data parsing | B optimize TS (done) | `parseCandle` without iterators/temporary arrays |
| WebSocket | A keep TS (none) | No feed; load would be ~0.005% of TS capacity |
| Indicators | B optimize TS (done) | −95% |
| Multi-timeframe | A keep TS | Native 15m/1h/4h candles, completed only; no aggregation in production |
| Screening | A keep TS | Faster through indicators |
| Ranking | A keep TS | < 10 ms for 3,000 tickers |
| Market regime | A keep TS | < 10 ms per scan |
| Derivatives | A keep TS | A few arithmetic operations per symbol; not ported |
| Historical processing | A keep TS | I/O-bound |
| Backtesting | B optimize TS (done) | 32 s → 1.6 s; BTC context computed once per step |

Not ported: portfolio, metrics, breadth, derivatives context, cost model, relative strength, text.

## Bottlenecks found
| Finding | Type | Status |
|---|---|---|
| `technicalindicators` + its garbage | CPU | Fixed |
| BTC context recomputed per candidate in the backtest | duplicate work | Fixed |
| Futures/holdings scans fetched 8 rolling-1h batches they never used (~195 weight each of 6,000/min) | API | Fixed |
| BTC/ETH candles fetched twice per spot scan | API | Fixed |
| Gate-only holdings (longest request chain) started last | latency | Fixed |
| Gate contracts/tickers + 24h ticker download, 1.3–1.9 s | network | Open: inherent without a cache |
| Klines, concurrency 6 | network | Kept: 12 gained ≤ 5%, more burst |
| UI rendering | – | No change needed; client bundle byte-identical (264 KB gzip) |

## Architecture options
- WASM in the browser: rejected. Nothing to compute there, +76 KB.
- WASM in the API route: technically easy (zero-dependency C ABI), ~1% of wall time.
- Native service: rejected. Needs hosting outside Vercel functions, breaks "no new infra".

## Crates (crates.io, 2026-12-24)
| Crate | Version (release) | License | Verdict |
|---|---|---|---|
| serde / serde_json | 1.0.230 / 1.0.157 (2026-12) | MIT/Apache-2.0 | Used |
| rayon | 1.12.0 (2026-04) | MIT/Apache-2.0 | Used, native only |
| tokio | 1.55.0 (2026-12) | MIT | Not needed: no network in Rust |
| reqwest | 0.13.5 (2026-09) | MIT/Apache-2.0 | Not needed |
| tokio-tungstenite, futures | 0.30.0, 0.3.34 | MIT(/Apache-2.0) | Not needed: no feed |
| rust_decimal | 1.43.0 (2026-09) | MIT | Rejected: would break f64 parity |
| polars, arrow | 0.55.2, 60.2.0 | MIT, Apache-2.0 | Rejected: 250-row windows, large builds |
| axum | 0.8.9 (2026-04) | MIT | Rejected: no service |
| wasm-bindgen, wasm-pack | 0.2.130, 0.15.2 | MIT/Apache-2.0 | Rejected: C ABI is enough |

Repositories: serde-rs/json, rayon-rs/rayon, tokio-rs/tokio, tokio-rs/axum, seanmonstar/reqwest, snapview/tokio-tungstenite, pola-rs/polars, apache/arrow-rs, paupino/rust-decimal, wasm-bindgen/wasm-bindgen.

## Security and cost
- `cargo audit` and `npm audit`: 0 findings. No secrets, no key endpoints. No infrastructure or cost change. `technicalindicators` is now dev-only (test oracle).
- WASM C ABI trusts its host for pointers and lengths; the bench host bounds payloads to 128 KiB. Harden before any real use.

## Reopen when one is true
- Engine compute exceeds 20% of warm scan wall time.
- Parameter sweeps exceed ~10 minutes in TypeScript (then: native backtest, 7× on one core, ~20× on four).
- A streaming feed above ~50,000 events/s is approved.

## Reproduce
See `CLAUDE.md` → Rust experiment. `bench/fetch-dataset.ts` captures new data, so hashes and absolute times will differ.
