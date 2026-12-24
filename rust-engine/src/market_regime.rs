//! Per-symbol regime, volatility profile, BTC context, breadth (`lib/regime.ts`, `lib/analytics/*`, `computeMarketContext`).
use crate::indicators::{atr_series, compute, slope, Snapshot};
use crate::market_data::{invert, Candle};
use crate::structure::{detect, zigzag, Trend};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Regime { Trending, Ranging, MeanReverting, Volatile, Calm }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Vol { Low, Normal, High }

pub fn classify(c: &[Candle], s: &Snapshot) -> (Regime, f64, Vol) {
    let n = c.len();
    let strength = if s.atr > 0.0 && n >= 20 { (slope(c[n - 20..].iter().map(|x| x.close)).abs() / s.atr * 100.0).min(100.0) }
        else if !s.ema20.is_nan() && !s.ema50.is_nan() { ((s.ema20 - s.ema50).abs() / s.ema50 * 100.0 * 5.0).min(50.0) } else { 0.0 };
    let mut vol = Vol::Normal;
    if s.bb_middle > 0.0 {
        let width = (s.bb_upper - s.bb_lower) / s.bb_middle;
        let average = average_width(c);
        let ratio = if average > 0.0 { width / average } else { 1.0 };
        if ratio > 1.5 { vol = Vol::High } else if ratio < 0.7 { vol = Vol::Low }
    }
    let stretched = s.rsi > 70.0 || s.rsi < 30.0 || s.vwap_dist.abs() > 3.0;
    let regime = if vol == Vol::High && strength > 40.0 { Regime::Volatile }
        else if strength > 50.0 && !stretched { Regime::Trending }
        else if stretched && vol != Vol::High { Regime::MeanReverting }
        else if strength < 20.0 && vol == Vol::Low { Regime::Calm } else { Regime::Ranging };
    (regime, strength, vol)
}

fn average_width(c: &[Candle]) -> f64 {
    let window = 50.min(c.len() / 2);
    if window < 20 { return 0.1; }
    let w = &c[c.len() - window..];
    let mean = w.iter().fold(0.0, |s, x| s + x.close) / window as f64;
    let variance = w.iter().fold(0.0, |s, x| s + (x.close - mean) * (x.close - mean)) / window as f64;
    if mean > 0.0 { 4.0 * variance.sqrt() / mean } else { 0.1 }
}

/// Averages the two middle values for even lengths. NaN when empty. Reorders the input.
pub fn median(v: &mut [f64]) -> f64 {
    if v.is_empty() { return f64::NAN; }
    v.sort_unstable_by(f64::total_cmp);
    let m = v.len() / 2;
    if v.len() % 2 == 1 { v[m] } else { (v[m - 1] + v[m]) / 2.0 }
}

#[derive(Clone, Copy, Debug)]
pub struct Volatility { pub natr_pct: f64, pub realized_pct: f64, pub range_expansion: f64, pub relative_volume: f64, pub wick_anomaly: bool, pub compressed: bool, pub bullish_expansion: bool }

pub fn volatility(m15: &[Candle], h1: &[Candle]) -> Volatility {
    let n = h1.len();
    let atr = atr_series(h1, 14);
    let atr_back = |k: usize| if n > k { atr[n - 1 - k] } else { f64::NAN };
    let last = h1[n - 1];
    let recent = &h1[n.saturating_sub(73)..];
    let returns: Vec<f64> = recent.windows(2).map(|w| (w[1].close / w[0].close).ln()).collect();
    let realized_pct = if returns.len() >= 24 {
        let mean = returns.iter().fold(0.0, |s, v| s + v) / returns.len() as f64;
        let variance = returns.iter().fold(0.0, |s, v| s + (v - mean) * (v - mean)) / (returns.len() as f64 - 1.0);
        variance.sqrt() * (24.0f64 * 365.0).sqrt() * 100.0
    } else { f64::NAN };
    let mut ranges: Vec<f64> = h1[n.saturating_sub(51)..n - 1].iter().map(|x| x.high - x.low).collect();
    let median_range = median(&mut ranges);
    let prior = &m15[m15.len().saturating_sub(21)..m15.len() - 1];
    let average = if prior.len() >= 10 { prior.iter().fold(0.0, |s, x| s + x.volume) / prior.len() as f64 } else { f64::NAN };
    let prior_atr = atr_back(1);
    let wick = (last.high - last.open.max(last.close)).max(last.open.min(last.close) - last.low);
    let mut window: Vec<f64> = atr[n.saturating_sub(105)..n.saturating_sub(5)].iter().copied().filter(|v| !v.is_nan()).collect();
    let enough = window.len() >= 50;
    let atr_median = median(&mut window);
    let prior_high = if n > 21 { h1[n - 21..n - 1].iter().fold(f64::MIN, |m, x| m.max(x.high)) } else { f64::NAN };
    Volatility {
        natr_pct: atr_back(0) / last.close * 100.0,
        realized_pct,
        range_expansion: if median_range > 0.0 { (last.high - last.low) / median_range } else { f64::NAN },
        relative_volume: if average > 0.0 { m15[m15.len() - 1].volume / average } else { f64::NAN },
        wick_anomaly: prior_atr != 0.0 && wick > prior_atr * 3.0,
        compressed: enough && atr_back(5) < atr_median * 0.75,
        bullish_expansion: last.high - last.low > prior_atr * 1.8 && last.close > prior_high,
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Risk { On, Neutral, Off }
#[derive(Clone, Copy, Debug)]
pub struct Context { pub risk: Risk, pub available: bool }
pub const NO_CONTEXT: Context = Context { risk: Risk::Neutral, available: false };

fn ema_direction(s: &Snapshot) -> Trend { if s.ema20 > s.ema50 { Trend::Up } else if s.ema20 < s.ema50 { Trend::Down } else { Trend::Range } }

pub fn market_context(h1: &[Candle], h4: &[Candle], short: bool) -> Context {
    if h1.len() < 20 || h4.len() < 20 { return NO_CONTEXT; }
    if short { return market_context(&invert(h1), &invert(h4), false); }
    let s1 = compute(h1);
    let vol = classify(h1, &s1).2;
    let structure = detect(h4, &zigzag(h4, 2.5)).trend;
    let t1 = ema_direction(&s1);
    let t4 = if structure == Trend::Range { ema_direction(&compute(h4)) } else { structure };
    let previous = h1[h1.len() - 2].close;
    let change = if previous > 0.0 { (s1.close - previous) / previous * 100.0 } else { 0.0 };
    let risk = if (t1 == Trend::Down && t4 == Trend::Down) || (change < -1.5 && vol == Vol::High) { Risk::Off }
        else if t1 == Trend::Up && t4 == Trend::Up && vol != Vol::High { Risk::On } else { Risk::Neutral };
    Context { risk, available: true }
}
