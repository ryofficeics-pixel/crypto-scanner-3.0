//! Indicator snapshot (`lib/indicators.ts`). NaN stands for "not available" (null in TypeScript).
use crate::market_data::Candle;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Ha { None, Bullish, Bearish, Transitioning }
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Divergence { None, Bullish, Bearish }

#[derive(Clone, Copy, Debug)]
pub struct Snapshot {
    pub rsi: f64, pub rsi_prev: f64,
    pub ema20: f64, pub ema50: f64, pub ema200: f64, pub ema20_prev: f64, pub ema50_prev: f64,
    pub macd_hist: f64, pub macd_hist_prev: f64, pub macd_hist_prev2: f64, pub macd_line: f64, pub macd_signal: f64,
    pub bb_upper: f64, pub bb_lower: f64, pub bb_middle: f64,
    pub stoch_k: f64, pub stoch_k_prev: f64, pub stoch_d: f64,
    pub atr: f64, pub volume: f64, pub volume_avg20: f64, pub close: f64, pub vwap_dist: f64,
    pub ha: Ha, pub obv: Divergence,
}

/// `parseFloat(x.toFixed(2))` for x in [0, 100]: exact decimal expansion, ties away from zero.
pub fn round2(x: f64) -> f64 {
    let scaled = x * 100.0;
    let floor = scaled.floor();
    let frac = scaled - floor;
    if (frac - 0.5).abs() < 1e-6 {
        let text = format!("{x:.70}");
        let dot = text.find('.').unwrap();
        let cents: f64 = text[..dot].parse::<f64>().unwrap() * 100.0 + text[dot + 1..dot + 3].parse::<f64>().unwrap();
        return (cents + if text.as_bytes()[dot + 3] >= b'5' { 1.0 } else { 0.0 }) / 100.0;
    }
    (if frac >= 0.5 { floor + 1.0 } else { floor }) / 100.0
}

/// Keeps the last `N` values; `at(0)` is the newest. NaN until written.
#[derive(Clone, Copy)]
struct Tail<const N: usize>([f64; N]);
impl<const N: usize> Tail<N> {
    fn new() -> Self { Tail([f64::NAN; N]) }
    #[inline(always)]
    fn push(&mut self, v: f64) { let mut i = N - 1; while i > 0 { self.0[i] = self.0[i - 1]; i -= 1; } self.0[0] = v; }
}

struct Ema { period: usize, k: f64, n: usize, sum: f64, value: f64 }
impl Ema {
    fn new(period: usize) -> Self { Ema { period, k: 2.0 / (period as f64 + 1.0), n: 0, sum: 0.0, value: f64::NAN } }
    #[inline(always)]
    fn push(&mut self, v: f64) -> Option<f64> {
        self.n += 1;
        if self.n < self.period { self.sum += v; return None; }
        if self.n == self.period {
            self.sum += v;
            self.value = self.sum / self.period as f64;
            if self.value == 0.0 { self.value = v * self.k; }
        } else {
            self.value = (v - self.value) * self.k + self.value;
        }
        Some(self.value)
    }
}

#[inline(always)]
fn true_range(c: &Candle, previous_close: f64) -> f64 {
    (c.high - c.low).max((c.high - previous_close).abs()).max((c.low - previous_close).abs())
}

/// Last Wilder ATR in the `prev + (x - prev) / n` form of `lib/indicators.ts`.
pub fn last_atr(c: &[Candle], period: usize) -> f64 {
    if c.len() <= period { return f64::NAN; }
    let mut sum = 0.0;
    for i in 1..=period { sum += true_range(&c[i], c[i - 1].close); }
    let (mut atr, k) = (sum / period as f64, 1.0 / period as f64);
    for i in period + 1..c.len() { atr = (true_range(&c[i], c[i - 1].close) - atr) * k + atr; }
    atr
}

/// ATR series in the `(prev * (n - 1) + x) / n` form of `lib/analytics/volatility.ts`; `out[i]` is NaN in warm-up.
pub fn atr_series(c: &[Candle], period: usize) -> Vec<f64> {
    let mut out = vec![f64::NAN; c.len()];
    if c.len() <= period { return out; }
    let mut sum = 0.0;
    for i in 1..=period { sum += true_range(&c[i], c[i - 1].close); }
    let mut atr = sum / period as f64;
    out[period] = atr;
    for i in period + 1..c.len() {
        atr = (atr * (period as f64 - 1.0) + true_range(&c[i], c[i - 1].close)) / period as f64;
        out[i] = atr;
    }
    out
}

/// Last two %K and last %D of Stoch RSI(14, 14, 3, 3), including the library's stop-at-zero window rescan.
fn stoch_rsi(rsi: &[f64]) -> (f64, f64, f64) {
    const P: usize = 14;
    let (mut high, mut low) = (0.0f64, f64::INFINITY);
    let (mut raw, mut k, mut d) = (Tail::<4>::new(), Tail::<4>::new(), f64::NAN);
    let (mut raw_sum, mut k_sum, mut n_raw, mut n_k) = (0.0, 0.0, 0usize, 0usize);
    for i in 0..rsi.len() {
        if i >= P {
            let w = &rsi[i + 1 - P..=i];
            if rsi[i - P] == high {
                if w[0] != 0.0 { high = w[0]; }
                for &v in w[1..].iter().take_while(|v| **v != 0.0) { if high <= v { high = v; } }
            }
            if rsi[i - P] == low {
                if w[0] != 0.0 { low = w[0]; }
                for &v in w[1..].iter().take_while(|v| **v != 0.0) { if low >= v { low = v; } }
            }
        }
        if high <= rsi[i] { high = rsi[i]; }
        if low >= rsi[i] { low = rsi[i]; }
        if i + 1 < P { continue; }
        let v = (rsi[i] - low) / (high - low) * 100.0;
        let v = if v.is_nan() { 0.0 } else { v };
        raw.push(v);
        n_raw += 1;
        raw_sum = if n_raw > 3 { raw_sum - raw.0[3] + v } else { raw_sum + v };
        if n_raw < 3 { continue; }
        let kv = raw_sum / 3.0;
        k.push(kv);
        n_k += 1;
        k_sum = if n_k > 3 { k_sum - k.0[3] + kv } else { k_sum + kv };
        if n_k >= 3 { d = k_sum / 3.0; }
    }
    (if n_k >= 3 { k.0[0] } else { f64::NAN }, if n_k >= 4 { k.0[1] } else { f64::NAN }, d)
}

pub fn slope(values: impl ExactSizeIterator<Item = f64> + Clone) -> f64 {
    let n = values.len();
    if n < 2 { return 0.0; }
    let x_mean = (n as f64 - 1.0) / 2.0;
    let y_mean = values.clone().fold(0.0, |s, v| s + v) / n as f64;
    let (mut num, mut den) = (0.0, 0.0);
    for (i, v) in values.enumerate() {
        let dx = i as f64 - x_mean;
        num += dx * (v - y_mean);
        den += dx * dx;
    }
    if den == 0.0 { 0.0 } else { num / den }
}

fn ha_trend(c: &[Candle]) -> Ha {
    if c.len() < 5 { return Ha::None; }
    let s = &c[c.len() - 5..];
    let mut open = (s[0].open + s[0].close) / 2.0;
    let mut close = (s[0].open + s[0].high + s[0].low + s[0].close) / 4.0;
    let mut bars = [(0.0, 0.0, 0.0, 0.0); 4];
    for (bar, x) in bars.iter_mut().zip(&s[1..]) {
        let hc = (x.open + x.high + x.low + x.close) / 4.0;
        let ho = (open + close) / 2.0;
        *bar = (ho, x.high.max(ho).max(hc), x.low.min(ho).min(hc), hc);
        (open, close) = (ho, hc);
    }
    let r = &bars[1..];
    let green = r.iter().all(|b| b.3 > b.0);
    let red = r.iter().all(|b| b.3 < b.0);
    if green && r.iter().all(|b| b.0.min(b.3) - b.2 < 1e-10 * b.3.abs()) { return Ha::Bullish; }
    if red && r.iter().all(|b| b.1 - b.0.max(b.3) < 1e-10 * b.3.abs()) { return Ha::Bearish; }
    if (r[2].3 > r[2].0) != (r[1].3 > r[1].0) { return Ha::Transitioning; }
    if green { Ha::Bullish } else if red { Ha::Bearish } else { Ha::None }
}

fn obv_divergence(c: &[Candle]) -> Divergence {
    if c.len() < 22 { return Divergence::None; }
    let s = &c[c.len() - 21..];
    let (mut obv, mut run) = ([0.0; 20], 0.0);
    for i in 1..21 {
        if s[i].close > s[i - 1].close { run += s[i].volume } else if s[i].close < s[i - 1].close { run -= s[i].volume }
        obv[i - 1] = run;
    }
    let price = slope(s[1..].iter().map(|c| c.close)) / (s[1..].iter().fold(0.0, |a, c| a + c.close) / 20.0);
    let mean = (obv.iter().fold(0.0, |a, v| a + v) / 20.0).abs();
    let flow = slope(obv.iter().copied()) / if mean == 0.0 { 1.0 } else { mean };
    const T: f64 = 0.0002;
    if price < -T && flow > T { Divergence::Bullish } else if price > T && flow < -T { Divergence::Bearish } else { Divergence::None }
}

fn vwap_dist(c: &[Candle]) -> f64 {
    if c.len() < 20 { return f64::NAN; }
    let (mut pv, mut vol) = (0.0, 0.0);
    for x in &c[c.len() - 20..] { pv += (x.high + x.low + x.close) / 3.0 * x.volume; vol += x.volume; }
    if vol == 0.0 { return f64::NAN; }
    let vwap = pv / vol;
    (c[c.len() - 1].close - vwap) / vwap * 100.0
}

pub fn compute(c: &[Candle]) -> Snapshot {
    let n = c.len();
    let (mut e12, mut e20, mut e26, mut e50, mut e200, mut sig) = (Ema::new(12), Ema::new(20), Ema::new(26), Ema::new(50), Ema::new(200), Ema::new(9));
    let (mut t20, mut t50, mut hist) = (Tail::<2>::new(), Tail::<2>::new(), Tail::<3>::new());
    let (mut line, mut signal, mut bb_sum) = (f64::NAN, f64::NAN, 0.0);
    let (mut gain, mut loss) = (0.0, 0.0);
    let mut rsi: Vec<f64> = Vec::with_capacity(n.saturating_sub(14));
    for i in 0..n {
        let v = c[i].close;
        let fast = e12.push(v);
        if let Some(x) = e20.push(v) { t20.push(x); }
        if let Some(x) = e50.push(v) { t50.push(x); }
        e200.push(v);
        if let (Some(f), Some(s)) = (fast, e26.push(v)) {
            line = f - s;
            if let Some(s) = sig.push(line) { signal = s; hist.push(line - s); }
        }
        bb_sum = if i >= 20 { bb_sum - c[i - 20].close + v } else { bb_sum + v };
        if i == 0 { continue; }
        let p = c[i - 1].close;
        let (up, down) = (v - p, p - v);
        if i <= 14 {
            if up > 0.0 { gain += up; }
            if down > 0.0 { loss += down; }
            if i < 14 { continue; }
            gain /= 14.0;
            loss /= 14.0;
        } else {
            gain = (gain * 13.0 + if up > 0.0 { up } else { 0.0 }) / 14.0;
            loss = (loss * 13.0 + if down > 0.0 { down } else { 0.0 }) / 14.0;
        }
        rsi.push(if loss == 0.0 { 100.0 } else if gain == 0.0 { 0.0 } else { round2(100.0 - 100.0 / (1.0 + gain / loss)) });
    }
    let (mut mid, mut width) = (f64::NAN, f64::NAN);
    if n >= 20 {
        mid = bb_sum / 20.0;
        width = (c[n - 20..].iter().fold(0.0, |s, x| s + (x.close - mid) * (x.close - mid)) / 20.0).sqrt() * 2.0;
    }
    let (stoch_k, stoch_k_prev, stoch_d) = stoch_rsi(&rsi);
    let back = |k: usize| if rsi.len() > k { rsi[rsi.len() - 1 - k] } else { f64::NAN };
    Snapshot {
        rsi: back(0), rsi_prev: back(1),
        ema20: t20.0[0], ema50: t50.0[0], ema200: e200.value, ema20_prev: t20.0[1], ema50_prev: t50.0[1],
        macd_hist: hist.0[0], macd_hist_prev: hist.0[1], macd_hist_prev2: hist.0[2], macd_line: line,
        macd_signal: if signal == 0.0 { f64::NAN } else { signal },
        bb_upper: mid + width, bb_lower: mid - width, bb_middle: mid,
        stoch_k, stoch_k_prev, stoch_d,
        atr: last_atr(c, 14),
        volume: c.last().map_or(0.0, |x| x.volume),
        volume_avg20: if n >= 20 { c[n - 20..].iter().fold(0.0, |s, x| s + x.volume) / 20.0 } else { f64::NAN },
        close: c.last().map_or(0.0, |x| x.close),
        vwap_dist: vwap_dist(c),
        ha: ha_trend(c), obv: obv_divergence(c),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round2_matches_javascript_to_fixed() {
        // Values from Node: parseFloat(x.toFixed(2)).
        for (x, want) in [(3.125, 3.13), (1.005, 1.0), (1.115, 1.11), (62.125, 62.13), (0.0, 0.0), (99.999, 100.0), (50.0, 50.0)] { assert_eq!(round2(x), want, "{x}"); }
    }
    #[test]
    fn warm_up_is_explicit() {
        let c = |n: usize| (0..n).map(|i| { let p = 100.0 + (i % 5) as f64; Candle { open_time: i as f64, open: p, high: p + 1.0, low: p - 1.0, close: p, volume: 1.0, close_time: i as f64 + 0.5, quote_volume: 1.0 } }).collect::<Vec<_>>();
        let s = compute(&c(199));
        assert!(s.ema200.is_nan() && !s.ema50.is_nan());
        assert!(!compute(&c(200)).ema200.is_nan());
        assert!(compute(&c(14)).rsi.is_nan() && !compute(&c(15)).rsi.is_nan());
        assert!(compute(&c(31)).stoch_k.is_nan() && !compute(&c(32)).stoch_k.is_nan());
        assert!(compute(&[]).close == 0.0);
    }
}
