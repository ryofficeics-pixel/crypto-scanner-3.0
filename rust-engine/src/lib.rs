//! Experimental port of the TypeScript decision core (`lib/`). Not used by the app; see `../RUST-DECISION.md`.
//! Formulas and floating-point operation order follow the TypeScript source so results can be compared bit for bit.
pub mod backtesting;
pub mod indicators;
pub mod market_data;
pub mod market_regime;
pub mod ranking;
pub mod screening;
pub mod stream;
pub mod structure;
#[cfg(target_arch = "wasm32")]
pub mod wasm;
