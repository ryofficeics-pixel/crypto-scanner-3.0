//! ZigZag pivots, BOS/CHoCH, liquidity zones, chart patterns (`lib/zigzag.ts`, `lib/smc.ts`, `lib/patterns.ts`).
use crate::market_data::Candle;

#[derive(Clone, Copy, Debug)]
pub struct Pivot { pub index: usize, pub price: f64, pub high: bool, pub confirmed_at: usize }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Trend { Range, Up, Down }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Event { None, BosBullish, BosBearish, ChochBullish, ChochBearish }
#[derive(Clone, Copy, Debug)]
pub struct Structure { pub trend: Trend, pub event: Event, pub level: f64, pub broken_at: usize }

pub fn zigzag(c: &[Candle], deviation: f64) -> Vec<Pivot> {
    let mut out: Vec<Pivot> = Vec::new();
    if c.len() < 3 { return out; }
    let mut trend = Trend::Range;
    let (mut hi, mut hi_i, mut lo, mut lo_i) = (c[0].high, 0, c[0].low, 0);
    for (i, x) in c.iter().enumerate().skip(1) {
        if x.high > hi { hi = x.high; hi_i = i; }
        if x.low < lo { lo = x.low; lo_i = i; }
        let turn_up = trend != Trend::Up && (x.high - lo) / lo * 100.0 >= deviation && lo_i < i;
        let turn_down = !turn_up && trend != Trend::Down && (hi - x.low) / hi * 100.0 >= deviation && hi_i < i;
        let (index, price, high) = if turn_up { (lo_i, lo, false) } else if turn_down { (hi_i, hi, true) } else { continue };
        if !out.last().is_some_and(|p| p.index == index && p.high == high) { out.push(Pivot { index, price, high, confirmed_at: i }); }
        if turn_up { trend = Trend::Up; hi = x.high; hi_i = i; } else { trend = Trend::Down; lo = x.low; lo_i = i; }
    }
    out
}

fn infer_trend<'a>(newest_first: impl Iterator<Item = &'a Pivot>) -> Trend {
    let (mut h, mut l, mut nh, mut nl) = ([0.0; 2], [0.0; 2], 0, 0);
    for p in newest_first {
        if p.high { if nh < 2 { h[nh] = p.price; nh += 1; } } else if nl < 2 { l[nl] = p.price; nl += 1; }
        if nh == 2 && nl == 2 { break; }
    }
    if nh < 2 || nl < 2 { Trend::Range } else if h[0] > h[1] && l[0] > l[1] { Trend::Up } else if h[0] < h[1] && l[0] < l[1] { Trend::Down } else { Trend::Range }
}

/// Latest close through a confirmed pivot. Only bars after the pivot's confirmation can break it.
pub fn detect(c: &[Candle], pivots: &[Pivot]) -> Structure {
    let mut latest: Option<(Structure, usize)> = None;
    for p in pivots {
        let from = (p.confirmed_at + 1).min(c.len());
        let Some(offset) = c[from..].iter().position(|x| if p.high { x.close > p.price } else { x.close < p.price }) else { continue };
        let at = from + offset;
        if latest.is_some_and(|(s, confirmed)| at < s.broken_at || (at == s.broken_at && p.confirmed_at <= confirmed)) { continue; }
        let prior = infer_trend(pivots.iter().rev().filter(|q| q.confirmed_at < at && q.index <= p.index));
        let event = match (p.high, prior) {
            (true, Trend::Down) => Event::ChochBullish, (true, _) => Event::BosBullish,
            (false, Trend::Up) => Event::ChochBearish, (false, _) => Event::BosBearish,
        };
        latest = Some((Structure { trend: if p.high { Trend::Up } else { Trend::Down }, event, level: p.price, broken_at: at }, p.confirmed_at));
    }
    latest.map_or_else(|| Structure { trend: infer_trend(pivots.iter().rev()), event: Event::None, level: f64::NAN, broken_at: 0 }, |(s, _)| s)
}

#[derive(Clone, Copy, Debug)]
pub struct Zone { pub buy_side: bool, pub level: f64, pub touches: usize, pub last_index: usize, pub confirmed_at: usize, pub swept_at: Option<usize>, pub reclaimed_at: Option<usize> }

pub fn liquidity_zones(pivots: &[Pivot], c: &[Candle]) -> Vec<Zone> {
    let mut zones: Vec<Zone> = Vec::new();
    for buy_side in [true, false] {
        let points: Vec<&Pivot> = pivots.iter().filter(|p| p.high == buy_side).collect();
        let mut used = vec![false; points.len()];
        for i in 0..points.len() {
            if used[i] { continue; }
            let base = points[i].price;
            let mut z = Zone { buy_side, level: 0.0, touches: 0, last_index: 0, confirmed_at: 0, swept_at: None, reclaimed_at: None };
            for j in i..points.len() {
                if used[j] || (j > i && (base - points[j].price).abs() / base * 100.0 > 0.5) { continue; }
                used[j] = true;
                z.level += points[j].price;
                z.touches += 1;
                z.last_index = z.last_index.max(points[j].index);
                z.confirmed_at = z.confirmed_at.max(points[j].confirmed_at);
            }
            if z.touches < 2 { continue; }
            z.level /= z.touches as f64;
            zones.push(z);
        }
    }
    for z in &mut zones {
        let Some(o) = c[z.confirmed_at..].iter().position(|x| if z.buy_side { x.high > z.level } else { x.low < z.level }) else { continue };
        let at = z.confirmed_at + o;
        z.swept_at = Some(at);
        z.reclaimed_at = c[at..c.len().min(at + 4)].iter().position(|x| if z.buy_side { x.close < z.level } else { x.close > z.level }).map(|k| at + k);
    }
    zones.sort_by(|a, b| a.level.total_cmp(&b.level));
    zones
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PatternKind { None, DoubleBottom, DoubleTop, Triangle, HeadShoulders, InverseHeadShoulders, AscendingWedge, DescendingWedge }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PatternStatus { None, Forming, Confirmed, Failed }
#[derive(Clone, Copy, Debug)]
pub struct Pattern { pub kind: PatternKind, pub status: PatternStatus, pub confidence: f64, pub bearish: bool }

fn first_break(c: &[Candle], start: usize, level: f64, above: bool) -> Option<usize> {
    let start = start.min(c.len());
    c[start..].iter().position(|x| if above { x.close > level } else { x.close < level }).map(|i| i + start)
}
fn pct_diff(a: f64, b: f64) -> f64 { (a - b).abs() / a.abs() * 100.0 }

fn resolve(kind: PatternKind, bearish: bool, confirmed: Option<usize>, failed: Option<usize>, conf: [f64; 2]) -> (Pattern, Option<usize>) {
    let status = if failed.is_some_and(|f| confirmed.is_none_or(|k| f < k)) { PatternStatus::Failed } else if confirmed.is_some() { PatternStatus::Confirmed } else { PatternStatus::Forming };
    let confidence = match status { PatternStatus::Confirmed => conf[0], PatternStatus::Forming => conf[1], _ => 0.1 };
    (Pattern { kind, status, confidence, bearish }, confirmed)
}

/// Last `N` pivots of one type, oldest first.
fn last_of<const N: usize>(p: &[Pivot], high: bool) -> Option<[Pivot; N]> {
    let mut out = [Pivot { index: 0, price: 0.0, high, confirmed_at: 0 }; N];
    let mut n = 0;
    for q in p.iter().rev().filter(|q| q.high == high).take(N) { n += 1; out[N - n] = *q; }
    (n == N).then_some(out)
}

fn three_point(p: &[Pivot], c: &[Candle], high: bool) -> Option<(Pattern, Option<usize>)> {
    let [l, h, r] = last_of::<3>(p, high)?;
    let valid = if high { h.price > l.price && h.price > r.price } else { h.price < l.price && h.price < r.price };
    if !valid || pct_diff(l.price, r.price) > 4.0 { return None; }
    let (mut sum, mut n) = (0.0, 0);
    for q in p.iter().filter(|q| q.high != high && q.index > l.index && q.index < r.index) { sum += q.price; n += 1; }
    if n < 2 { return None; }
    let from = r.confirmed_at + 1;
    Some(resolve(if high { PatternKind::HeadShoulders } else { PatternKind::InverseHeadShoulders }, high,
        first_break(c, from, sum / n as f64, !high), first_break(c, from, h.price, high), [0.78, 0.5]))
}

fn double(p: &[Pivot], c: &[Candle], high: bool) -> Option<(Pattern, Option<usize>)> {
    let [a, b] = last_of::<2>(p, high)?;
    if pct_diff(a.price, b.price) > 1.5 { return None; }
    let neckline = p.iter().rev().find(|q| q.high != high && q.index > a.index && q.index < b.index)?.price;
    let from = b.confirmed_at + 1;
    let limit = if high { a.price.max(b.price) } else { a.price.min(b.price) };
    Some(resolve(if high { PatternKind::DoubleTop } else { PatternKind::DoubleBottom }, high, first_break(c, from, neckline, !high), first_break(c, from, limit, high), [0.72, 0.45]))
}

fn compression(p: &[Pivot], c: &[Candle]) -> Option<(Pattern, Option<usize>)> {
    let (h, l) = (last_of::<3>(p, true)?, last_of::<3>(p, false)?);
    let slope = |x: &[Pivot; 3]| (x[2].price - x[0].price) / x[0].price.abs() / (x[2].index as f64 - x[0].index as f64).max(1.0);
    let (hs, ls) = (slope(&h), slope(&l));
    let (kind, bearish) = if hs < 0.0 && ls > 0.0 { (PatternKind::Triangle, false) }
        else if hs > 0.0 && ls > hs { (PatternKind::AscendingWedge, true) }
        else if hs < ls && hs < 0.0 && ls < 0.0 { (PatternKind::DescendingWedge, false) } else { return None };
    let from = p[p.len() - 1].confirmed_at + 1;
    let (up, down) = (first_break(c, from, h[2].price, true), first_break(c, from, l[2].price, false));
    Some(if bearish { resolve(kind, true, down, up, [0.68, 0.4]) } else { resolve(kind, false, up, down, [0.68, 0.4]) })
}

pub fn detect_pattern(p: &[Pivot], c: &[Candle], volume_avg20: f64) -> Pattern {
    let none = Pattern { kind: PatternKind::None, status: PatternStatus::None, confidence: 0.0, bearish: false };
    if p.len() < 4 { return none; }
    let found = three_point(p, c, false).or_else(|| three_point(p, c, true)).or_else(|| double(p, c, false)).or_else(|| double(p, c, true)).or_else(|| compression(p, c));
    let Some((mut pattern, at)) = found else { return none };
    if let (PatternStatus::Confirmed, Some(at)) = (pattern.status, at) {
        if volume_avg20 > 0.0 && !(c[at].volume >= volume_avg20 * 1.2) { pattern.confidence *= 0.75; }
    }
    pattern
}
