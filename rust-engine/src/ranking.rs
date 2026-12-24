//! Candidate funnel ranking and result ordering (`lib/market/candidates.ts`, final sort in `lib/scan/run-scan.ts`).
use crate::screening::Tier;

#[derive(Clone, Debug)]
pub struct Ticker { pub symbol: String, pub last_price: f64, pub change_24h: f64, pub quote_volume: f64, /** NaN when unknown. */ pub change_1h: f64 }

fn stable_hash(value: &str) -> u32 { value.bytes().fold(2166136261, |h, b| (h ^ b as u32).wrapping_mul(16777619)) }

/// Indexes into `tickers` with their discovery score, best first; the last `exploration` are deterministic explorers.
pub fn rank_candidates(tickers: &[Ticker], deep_scan: usize, exploration: usize, seed: &str) -> Vec<(usize, f64)> {
    let mut ranked: Vec<(usize, f64)> = tickers.iter().enumerate().filter(|(_, t)| t.last_price > 0.0 && t.quote_volume >= 500_000.0).map(|(i, t)| {
        let volume = (t.quote_volume.log10() - 4.0).max(0.0);
        let hour = if t.change_1h.is_nan() { 0.0 } else { t.change_1h.abs().min(30.0) };
        (i, volume * 8.0 + hour * 2.5 + t.change_24h.abs().min(60.0) * 0.5)
    }).collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| tickers[a.0].symbol.cmp(&tickers[b.0].symbol)));
    if ranked.len() <= deep_scan { return ranked; }
    let mut rest = ranked.split_off(deep_scan - exploration);
    rest.sort_by_cached_key(|r| stable_hash(&format!("{seed}:{}", tickers[r.0].symbol)));
    ranked.extend(rest.into_iter().take(exploration));
    ranked
}

/// Tier, then score, then symbol.
pub fn rank_results(results: &mut [(String, Tier, f64)]) {
    results.sort_by(|a, b| a.1.cmp(&b.1).then(b.2.total_cmp(&a.2)).then_with(|| a.0.cmp(&b.0)));
}
