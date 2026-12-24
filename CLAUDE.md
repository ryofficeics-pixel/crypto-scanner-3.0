# CLAUDE.md

Research/decision-support scanner. **Not** an execution bot: no orders, no private keys, no account endpoints.

Commands
- `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, `npm run e2e -- --trace off`
- `npm run backtest -- --market spot|futures [--provider gate|binance] --symbols A,B --days N --stepHours H`
- `npm run e2e:fixtures` regenerates synthetic UI fixtures.

Rules
- Fail closed on price/candle/symbol/contract/timestamp/market-type validation. Never fabricate or fill data.
- Missing evidence is never positive. Quality score ≠ probability.
- Do not change signal semantics, weights, thresholds, or API contracts silently: bump `SIGNAL_VERSION`, update `docs/architecture/*` and `docs/CHANGELOG.md`.
- Spot is LONG-only. Perps may be LONG/SHORT; SHORT reuses LONG logic via `invertCandles`.
- Production and research must call the same engine functions.
- Pinned holdings (`lib/scan/holdings.ts`, env `HOLDINGS`) bypass candidate selection only, never validation.
- No new infra (DB, Redis, queues, workers, WebSockets) or paid APIs.
- No force-push. No secrets.

UI (5.0): `components/scanner/*`, hash routes `#/<view>[/asset/<market:symbol:exchange>]`, chart via `/api/candles` + lazy `lightweight-charts`. UI never recomputes scores. Docs: `docs/UI_DESIGN_SYSTEM.md`, `docs/MOBILE_UX_TEST_REPORT.md`. Kill any server on :3100 before e2e (`reuseExistingServer`).

Indicators: `lib/indicators.ts` is an in-house kernel, bit-identical to `technicalindicators` (dev-only test oracle). Floating-point operation order is part of the contract; run `tests/unit/indicator-parity.test.ts` after any edit.

Rust experiment (`rust-engine/`, decision: `RUST-DECISION.md`): not used by the app, build or CI. Never import it from `app/`, `lib/` or `components/`. It ports signal v6.1.0 (v6.1.1 changed inputs only, not the ported logic); re-port or delete it when signal logic changes.
- Build/test: `cd rust-engine && cargo test --release && cargo build --release && cargo build --release --target wasm32-unknown-unknown --lib` (needs `rustup target add wasm32-unknown-unknown`)
- Data (repo root, ~2 min, public endpoints): `npx tsx rust-engine/bench/fetch-dataset.ts`; optional `bench/capture-stream.ts`
- Parity: `npx tsx rust-engine/bench/parity.ts`; engine hash across commits: `bench/fingerprint.ts screen|spot|perp`
- Bench: `rust-engine/target/release/bench`, then `node --expose-gc --import tsx rust-engine/bench/bench.ts [wasm]`; live: `bench/live-scan.ts`, `bench/timeline.ts`
- Dependencies: serde, serde_json, rayon (native). Add none without a measured need.

Map: see `docs/audit/REPOSITORY_MAP.md`. Data sources: `docs/audit/DATA_SOURCE_MATRIX.md`.
