//! Point-in-time decisions and single-trade simulation (`research/backtest/runner.ts`, `simulator.ts`).
//! Funding is not modelled here (the benchmark dataset has none); portfolio and metrics stay in TypeScript.
use crate::market_data::Candle;
use crate::market_regime::{market_context, Context, NO_CONTEXT};
use crate::screening::*;

pub struct Series { pub symbol: String, pub m15: Vec<Candle>, pub h1: Vec<Candle>, pub h4: Vec<Candle> }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Outcome { Win, Loss, Timeout, Unfilled, InvalidatedBeforeFill }
#[derive(Clone, Copy, Debug)]
pub struct Trade { pub time: f64, pub symbol: usize, pub decision: Decision, pub outcome: Outcome, pub net_pct: f64 }
#[derive(Clone, Copy)]
pub struct Costs { pub fee: f64, pub slippage: f64, pub expiry_bars: usize, pub max_bars: usize }

/// Up to 250 candles closed at or before `time`: no later candle is reachable from a decision.
fn window(c: &[Candle], time: f64) -> &[Candle] {
    let end = c.partition_point(|x| x.close_time <= time);
    &c[end.saturating_sub(250)..end]
}

pub fn simulate(d: &Decision, signal_index: usize, c: &[Candle], k: &Costs) -> (Outcome, f64) {
    let side = if d.short { -1.0 } else { 1.0 };
    let beyond_stop = |p: f64| if d.short { p >= d.stop } else { p <= d.stop };
    let first = signal_index + 1;
    let fill = match d.entry_type {
        Entry::Wait => None,
        Entry::Market => (first < c.len()).then_some(first),
        Entry::Limit => {
            let mut found = None;
            for i in first..=(signal_index + k.expiry_bars).min(c.len() - 1) {
                if beyond_stop(c[i].open) { return (Outcome::InvalidatedBeforeFill, 0.0); }
                if c[i].low <= d.entry && c[i].high >= d.entry { found = Some(i); break; }
            }
            found
        }
    };
    let Some(fill) = fill else { return (Outcome::Unfilled, 0.0) };
    let fill_price = if d.entry_type == Entry::Market { c[fill].open } else { d.entry };
    let last = (fill + k.max_bars).min(c.len() - 1);
    let (mut exit, mut outcome) = (c[last].close, Outcome::Timeout);
    for i in fill..=last {
        if i > fill && beyond_stop(c[i].open) { exit = c[i].open; outcome = Outcome::Loss; break; }
        let (stop_hit, target_hit) = if d.short { (c[i].high >= d.stop, c[i].low <= d.target1) } else { (c[i].low <= d.stop, c[i].high >= d.target1) };
        if stop_hit { exit = d.stop; outcome = Outcome::Loss; break; } // stop first on a collision
        if target_hit { exit = d.target1; outcome = Outcome::Win; break; }
    }
    let entry_exec = fill_price * (1.0 + side * k.slippage);
    let exit_exec = exit * (1.0 - side * k.slippage);
    let fees = k.fee + k.fee * (exit_exec / entry_exec);
    (outcome, (side * (exit_exec - entry_exec) / entry_exec - fees) * 100.0)
}

/// Decisions of one symbol at every step. Symbols are independent, so callers may run this in parallel.
/// `contexts[i]` is the (LONG, SHORT) BTC context at step `i`.
fn run_symbol(index: usize, s: &Series, times: &[f64], contexts: &[(Context, Context)], perp: bool, k: &Costs) -> Vec<Trade> {
    let mut out = Vec::new();
    for (&time, cx) in times.iter().zip(contexts) {
        let (m15, h1, h4) = (window(&s.m15, time), window(&s.h1, time), window(&s.h4, time));
        if m15.len() < 250 || h1.len() < 250 || h4.len() < 50 { continue; }
        let volume = h1[h1.len() - 24..].iter().fold(0.0, |a, c| a + if c.quote_volume.is_nan() { c.close * c.volume } else { c.quote_volume });
        if volume < 500_000.0 { continue; }
        let x = Inputs { m15, h1, h4, price: h1[h1.len() - 1].close, now: time, funding: Funding::Missing, context: cx.0, gate: BtcGate::Off, lsr_recency: perp.then_some(6) };
        let Some(d) = (if perp { scan_perpetual(&x, cx.1) } else { scan(&x, false) }) else { continue };
        if d.tier == Tier::None { continue; }
        let signal_index = s.h1.partition_point(|c| c.close_time <= time) - 1;
        let (outcome, net_pct) = simulate(&d, signal_index, &s.h1, k);
        out.push(Trade { time, symbol: index, decision: d, outcome, net_pct });
    }
    out
}

/// Deep-scans every symbol each step (the TypeScript runner does the same while symbols <= deepScanCount).
pub fn run(series: &[Series], start: f64, end: f64, step_ms: f64, perp: bool, k: &Costs, parallel: bool) -> Vec<Trade> {
    let steps = ((end - start) / step_ms).floor() as usize;
    let times: Vec<f64> = (0..=steps).map(|i| start + i as f64 * step_ms).collect();
    let btc = series.iter().find(|s| s.symbol == "BTCUSDT");
    let contexts: Vec<(Context, Context)> = times.iter().map(|&t| btc.map_or((NO_CONTEXT, NO_CONTEXT), |b| {
        let (h1, h4) = (window(&b.h1, t), window(&b.h4, t));
        (market_context(h1, h4, false), if perp { market_context(h1, h4, true) } else { NO_CONTEXT })
    })).collect();
    let job = |(i, s): (usize, &Series)| run_symbol(i, s, &times, &contexts, perp, k);
    #[cfg(not(target_arch = "wasm32"))]
    let per_symbol: Vec<Vec<Trade>> = if parallel { use rayon::prelude::*; series.par_iter().enumerate().map(job).collect() } else { series.iter().enumerate().map(job).collect() };
    #[cfg(target_arch = "wasm32")]
    let per_symbol: Vec<Vec<Trade>> = { let _ = parallel; series.iter().enumerate().map(job).collect() };
    let mut out: Vec<Trade> = per_symbol.into_iter().flatten().collect();
    out.sort_by(|a, b| a.time.total_cmp(&b.time).then(a.symbol.cmp(&b.symbol)));
    out
}
