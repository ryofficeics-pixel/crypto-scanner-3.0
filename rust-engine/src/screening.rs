//! Evidence, setup classification, score, plan, tier (`scanSymbol` / `scanPerpetual` in `lib/scoring.ts`, v6.1.0).
//! Text output (reasons, notes, warnings), cost model and listing/exit-liquidity display fields are not ported.
use crate::indicators::{compute, Divergence, Ha, Snapshot};
use crate::market_data::{invert, Candle};
use crate::market_regime::{classify, volatility, Context, Regime, Risk};
use crate::structure::*;

pub const KLINES_LIMIT: usize = 250;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Setup { None, NewListing, TrendPullback, Breakout, SweepReversal, MeanReversion, EarlyMomentum, VolExpansion }
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Tier { S, A, B, None }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Entry { Market, Limit, Wait }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Funding { Missing, ExtremeShort, ExtremeLong, Other }
/// BTC daily close vs SMA100. `Off`: rule disabled for the market.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum BtcGate { Off, Unavailable, Above, Below }

#[derive(Clone, Copy, Debug)]
pub struct Inputs<'a> {
    pub m15: &'a [Candle], pub h1: &'a [Candle], pub h4: &'a [Candle],
    pub price: f64, pub now: f64, pub funding: Funding, pub context: Context, pub gate: BtcGate,
    /// None = v6.0.0 / spot behaviour (any time in the window).
    pub lsr_recency: Option<usize>,
}

#[derive(Clone, Copy, Debug)]
pub struct Decision {
    pub short: bool, pub setup: Setup, pub score: f64, pub tier: Tier, pub blockers: u32,
    pub entry_type: Entry, pub entry: f64, pub stop: f64, pub target1: f64, pub target2: f64, pub rr1: f64, pub rr2: f64,
    /// structure, trend, momentum, participation, meanReversion, derivatives, marketContext
    pub evidence: [f64; 7],
    pub trend: Trend, pub event: Event, pub pattern: Pattern, pub regime: Regime, pub conflict: bool,
}

fn round_js(x: f64) -> f64 { let f = x.floor(); if x - f >= 0.5 { f + 1.0 } else { f } }
fn clamp01(x: f64) -> f64 { if x.is_finite() { x.clamp(0.0, 1.0) } else { 0.0 } }
/// Mean of the finite values, 0 when none.
fn average(v: &[f64]) -> f64 {
    let (mut s, mut n) = (0.0, 0);
    for x in v { if x.is_finite() { s += x; n += 1; } }
    if n == 0 { 0.0 } else { s / n as f64 }
}
const NA: f64 = f64::NAN;

fn momentum(s: &Snapshot) -> f64 {
    let rsi = if s.rsi.is_nan() { NA } else if s.rsi > s.rsi_prev { 0.7 } else { clamp01((s.rsi - 25.0) / 40.0) };
    let base = if s.stoch_k.is_nan() { NA } else { clamp01(s.stoch_k / 70.0) };
    let stoch = if s.stoch_k > s.stoch_k_prev { base.max(0.65) } else { base };
    let macd = if s.macd_hist.is_nan() || s.macd_hist_prev.is_nan() { NA } else if s.macd_hist >= 0.0 { 0.8 } else if s.macd_hist > s.macd_hist_prev { 0.65 } else { 0.2 };
    let ha = match s.ha { Ha::Bullish => 0.8, Ha::Transitioning => 0.55, Ha::Bearish => 0.1, Ha::None => NA };
    average(&[rsi, stoch, macd, ha])
}

fn evidence(i15: &Snapshot, i1: &Snapshot, i4: &Snapshot, st: &Structure, sweep: bool, p: &Pattern, funding: Funding, cx: &Context) -> [f64; 7] {
    let bullish = matches!(st.event, Event::BosBullish | Event::ChochBullish);
    let by_trend = |up, down, range| match st.trend { Trend::Up => up, Trend::Down => down, Trend::Range => range };
    let structure = clamp01((if sweep { 0.95f64 } else { 0.0 }).max(if bullish { 0.9 } else { 0.0 }).max(by_trend(0.68, 0.12, 0.4))
        .max(if p.status == PatternStatus::Confirmed && !p.bearish { p.confidence } else { 0.0 }));
    let ema = |s: &Snapshot, up, down| if s.ema20.is_nan() || s.ema50.is_nan() { NA } else if s.ema20 > s.ema50 { up } else { down };
    let ratio = if i15.volume_avg20 > 0.0 { clamp01((i15.volume / i15.volume_avg20 - 0.6) / 1.4) } else { NA };
    let mean_reversion = average(&[
        if i1.rsi.is_nan() { NA } else if i1.rsi < 30.0 { 0.9 } else if i1.rsi < 40.0 { 0.65 } else if i1.rsi > 70.0 { 0.1 } else { 0.35 },
        if i1.bb_lower.is_nan() { NA } else if i1.close <= i1.bb_lower * 1.01 { 0.85 } else if i1.close >= i1.bb_upper { 0.1 } else { 0.4 },
        if i1.vwap_dist.is_nan() { NA } else if i1.vwap_dist < -2.0 { 0.85 } else if i1.vwap_dist < 0.0 { 0.6 } else { 0.25 },
    ]);
    [
        structure,
        average(&[ema(i1, 0.75, 0.2), ema(i4, 0.85, 0.15), by_trend(0.8, 0.1, 0.45)]),
        average(&[momentum(i1), momentum(i4)]),
        average(&[ratio, match i1.obv { Divergence::Bullish => 0.8, Divergence::Bearish => 0.15, Divergence::None => 0.45 }]),
        mean_reversion,
        match funding { Funding::ExtremeShort => if sweep || bullish { 0.75 } else { 0.25 }, Funding::ExtremeLong => 0.15, Funding::Other => 0.5, Funding::Missing => 0.4 },
        if !cx.available { 0.4 } else { match cx.risk { Risk::On => 0.8, Risk::Off => 0.2, Risk::Neutral => 0.55 } },
    ]
}

fn weights(s: Setup) -> Option<[f64; 7]> {
    Some(match s {
        Setup::TrendPullback => [0.22, 0.26, 0.16, 0.12, 0.08, 0.04, 0.12],
        Setup::Breakout | Setup::VolExpansion => [0.27, 0.2, 0.15, 0.2, 0.02, 0.04, 0.12],
        Setup::SweepReversal => [0.32, 0.08, 0.2, 0.16, 0.1, 0.04, 0.1],
        Setup::MeanReversion => [0.2, 0.08, 0.2, 0.12, 0.26, 0.04, 0.1],
        Setup::EarlyMomentum => [0.14, 0.18, 0.25, 0.23, 0.02, 0.04, 0.14],
        Setup::None | Setup::NewListing => return None,
    })
}

struct Plan { entry_type: Entry, entry: f64, stop: f64, t1: f64, t2: f64 }

fn plan(setup: Setup, price: f64, atr: f64, pivots: &[Pivot], zones: &[Zone], c: &[Candle]) -> Plan {
    let lows = || pivots.iter().rev().filter(|p| !p.high && p.price < price);
    let mut swept: Option<&Zone> = None;
    for z in zones.iter().filter(|z| !z.buy_side && z.reclaimed_at.is_some()) { if swept.is_none_or(|s| z.last_index > s.last_index) { swept = Some(z); } }
    let low = swept.and_then(|z| z.swept_at).map(|i| c[i].low).or_else(|| lows().next().map(|p| p.price));
    let mut stop = match low { Some(l) if l < price => l - atr * 0.2, _ => price - atr * 1.5 };
    if stop <= 0.0 || price - stop > atr * 5.0 { stop = (price - atr * 1.5).max(price * 0.5); }
    let (mut entry, mut entry_type) = (price, Entry::Wait);
    match setup {
        Setup::Breakout | Setup::SweepReversal => entry_type = Entry::Market,
        Setup::TrendPullback | Setup::MeanReversion => if let Some(p) = lows().find(|p| price - p.price <= atr * 1.5) { entry = p.price; entry_type = Entry::Limit; },
        _ => {}
    }
    let (mut t1, mut t2) = (f64::INFINITY, f64::INFINITY);
    let targets = || zones.iter().filter(|z| z.buy_side).map(|z| z.level).chain(pivots.iter().filter(|p| p.high).map(|p| p.price)).filter(|t| *t > entry);
    for t in targets() { t1 = t1.min(t); }
    if t1.is_infinite() { t1 = entry + atr * 2.5; }
    for t in targets() { if t > t1 { t2 = t2.min(t); } }
    if t2.is_infinite() { t2 = entry + atr * 4.0; }
    Plan { entry_type, entry, stop, t1, t2 }
}

/// Blocker bits, in the order `scanSymbol` pushes its messages.
pub mod blocker { pub const EXIT_LIQUIDITY: u32 = 1; pub const STRUCTURE: u32 = 2; pub const PATTERN: u32 = 4; pub const COVERAGE: u32 = 8; pub const BTC_GATE: u32 = 16; pub const PLAN: u32 = 32; pub const REWARD: u32 = 64; }

/// One side. `None` on too little history or an unusable price (fail closed).
pub fn scan(x: &Inputs, short: bool) -> Option<Decision> {
    if x.m15.len() < 2 || x.h1.len() < 2 || x.h4.len() < 2 || !(x.price > 0.0) { return None; }
    let mirrored;
    let (m15, h1, h4): (&[Candle], &[Candle], &[Candle]) = if short {
        mirrored = (invert(x.m15), invert(x.h1), invert(x.h4));
        (&mirrored.0, &mirrored.1, &mirrored.2)
    } else { (x.m15, x.h1, x.h4) };
    let price = if short { 1.0 / x.price } else { x.price };
    let funding = match (short, x.funding) { (true, Funding::ExtremeShort) => Funding::ExtremeLong, (true, Funding::ExtremeLong) => Funding::ExtremeShort, (_, f) => f };

    let (i15, i1, i4) = (compute(m15), compute(h1), compute(h4));
    let (regime, _, _) = classify(h1, &i1);
    let pivots = zigzag(h4, 2.5);
    let st = detect(h4, &pivots);
    let mut zones = liquidity_zones(&pivots, h4);
    if let Some(bars) = x.lsr_recency {
        for z in zones.iter_mut().filter(|z| !z.buy_side) {
            if let Some(r) = z.reclaimed_at { if !(r + bars >= h4.len() && price > z.level) { z.swept_at = None; z.reclaimed_at = None; } }
        }
    }
    let mut pattern = detect_pattern(&pivots, h4, i4.volume_avg20);
    if pattern.kind == PatternKind::None { pattern = detect_pattern(&zigzag(h1, 2.0), h1, i1.volume_avg20); }
    let vol = volatility(m15, h1);
    let sweep = zones.iter().any(|z| !z.buy_side && z.reclaimed_at.is_some());
    let ev = evidence(&i15, &i1, &i4, &st, sweep, &pattern, funding, &x.context);

    let partial = if x.m15.len() < KLINES_LIMIT { x.m15 } else if x.h1.len() < KLINES_LIMIT { x.h1 } else { x.h4 };
    let new_listing = partial.len() < KLINES_LIMIT && (x.now - partial[0].open_time).max(0.0) / 3_600_000.0 <= 48.0;
    let mut exit = false;
    if new_listing && partial.len() >= 3 {
        let ath = partial.iter().fold(f64::MIN, |m, c| m.max(c.high));
        let first = partial[0].close;
        exit = (ath - first) / first * 100.0 >= 20.0 && (partial[partial.len() - 1].close - ath) / ath * 100.0 <= -15.0;
    }
    let ready = m15.len() >= 50 && h1.len() >= 50 && h4.len() >= 50;
    let mut setup = if new_listing && !ready { Setup::NewListing }
        else if sweep && ev[0] >= 0.65 && ev[2] >= 0.5 { Setup::SweepReversal }
        else if matches!(st.event, Event::BosBullish | Event::ChochBullish) && ev[1] >= 0.58 && ev[3] >= 0.35 { Setup::Breakout }
        else if regime == Regime::Trending && ev[1] >= 0.62 && ev[0] >= 0.45 && ev[2] >= 0.45 { Setup::TrendPullback }
        else if matches!(regime, Regime::Ranging | Regime::MeanReverting) && ev[4] >= 0.65 && ev[2] >= 0.5 && ev[0] >= 0.35 { Setup::MeanReversion }
        else if ev[2] >= 0.72 && ev[3] >= 0.65 && ev[1] >= 0.5 { Setup::EarlyMomentum }
        else if vol.compressed && vol.bullish_expansion && ev[3] >= 0.5 && ev[1] >= 0.45 { Setup::VolExpansion }
        else { Setup::None };

    let mut blockers = 0;
    if !short && exit { blockers |= blocker::EXIT_LIQUIDITY; setup = Setup::None; }
    if st.trend == Trend::Down && st.event != Event::ChochBullish { blockers |= blocker::STRUCTURE; }
    if pattern.status == PatternStatus::Confirmed && pattern.bearish { blockers |= blocker::PATTERN; }
    // Families that can be missing: trend, momentum, mean reversion.
    let missing = [&[i1.ema20, i1.ema50, i4.ema20, i4.ema50][..], &[i1.rsi, i1.stoch_k, i1.macd_hist, i4.rsi, i4.stoch_k, i4.macd_hist], &[i1.rsi, i1.bb_lower, i1.vwap_dist]]
        .iter().filter(|family| family.iter().all(|v| v.is_nan())).count();
    if missing >= 2 { blockers |= blocker::COVERAGE; }
    if x.gate == BtcGate::Unavailable || x.gate == if short { BtcGate::Above } else { BtcGate::Below } { blockers |= blocker::BTC_GATE; }

    let w = weights(setup);
    let mut score = match (w, setup) {
        (Some(w), _) => {
            let mut s = ev.iter().zip(w).fold(0.0, |s, (e, w)| s + e * w) * 100.0;
            if regime == Regime::Volatile { s -= 8.0; }
            if regime == Regime::Calm && setup == Setup::EarlyMomentum { s -= 8.0; }
            if x.context.risk == Risk::Off { s -= 6.0; }
            round_js(s.clamp(0.0, 100.0))
        }
        (None, Setup::NewListing) => 45.0,
        _ => round_js(average(&ev) * 100.0).min(49.0),
    };
    if blockers != 0 { score = score.min(49.0); }

    let atr = if i1.atr > 0.0 { i1.atr } else { price * 0.02 };
    let p = plan(setup, price, atr, &pivots, &zones, h4);
    let back = |v: f64| if short { 1.0 / v } else { v };
    let (entry, stop, target1, target2) = (back(p.entry), back(p.stop), back(p.t1), back(p.t2));
    let risk = (entry - stop).abs();
    let rr = |t: f64| if risk > 0.0 { (t - entry).abs() / risk } else { 0.0 };
    let (rr1, rr2) = (rr(target1), rr(target2));
    if w.is_some() {
        let finite = [entry, stop, target1].iter().all(|v| v.is_finite() && *v > 0.0);
        let sided = if short { stop > entry && target1 < entry } else { stop < entry && target1 > entry };
        if !finite || !sided { blockers |= blocker::PLAN; }
        if rr1 < 1.5 { blockers |= blocker::REWARD; }
        if blockers != 0 { score = score.min(49.0); }
    }
    let mut tier = if w.is_none() || blockers != 0 { Tier::None } else if score >= 80.0 { Tier::S } else if score >= 68.0 { Tier::A } else if score >= 55.0 { Tier::B } else { Tier::None };
    if setup == Setup::VolExpansion && tier < Tier::B { tier = Tier::B; }
    Some(Decision {
        short, setup, score, tier, blockers, entry_type: if tier == Tier::None { Entry::Wait } else { p.entry_type },
        entry, stop, target1, target2, rr1, rr2, evidence: ev, trend: st.trend, event: st.event, pattern, regime, conflict: false,
    })
}

/// Both sides; two actionable sides are a conflict and produce no direction.
pub fn scan_perpetual(x: &Inputs, short_context: Context) -> Option<Decision> {
    let long = scan(x, false)?;
    let short = scan(&Inputs { context: short_context, ..*x }, true)?;
    let by_score = if long.score >= short.score { long } else { short };
    if long.tier != Tier::None && short.tier != Tier::None { return Some(Decision { tier: Tier::None, entry_type: Entry::Wait, conflict: true, ..by_score }); }
    Some(if long.tier < short.tier { long } else if short.tier < long.tier { short } else { by_score })
}
