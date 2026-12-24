//! Plain C ABI over linear memory (no wasm-bindgen). The host allocates, writes f64 / UTF-8, calls, reads.
use crate::{indicators, market_data::*, market_regime::*, screening::*};
use std::slice::{from_raw_parts, from_raw_parts_mut};

/// Buffer of `n` f64; lives until `release`.
#[no_mangle]
pub extern "C" fn reserve(n: usize) -> *mut f64 { Box::into_raw(vec![0.0f64; n].into_boxed_slice()) as *mut f64 }
/// # Safety
/// `p`/`n` must come from one `reserve` call.
#[no_mangle]
pub unsafe extern "C" fn release(p: *mut f64, n: usize) { drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(p, n))); }

/// JSON kline payload -> candles at `out` (room for 250). Returns the count, or -1 when malformed.
/// # Safety
/// `json..json+len` and 250 candles at `out` must be valid.
#[no_mangle]
pub unsafe extern "C" fn parse(json: *const u8, len: usize, now: f64, out: *mut Candle) -> i32 {
    let Some(c) = parse_klines(from_raw_parts(json, len), now, KLINES_LIMIT) else { return -1 };
    from_raw_parts_mut(out, c.len()).copy_from_slice(&c);
    c.len() as i32
}

/// Writes 23 numeric fields then Heikin-Ashi and OBV codes.
/// # Safety
/// `n` candles at `c` and 25 f64 at `out` must be valid.
#[no_mangle]
pub unsafe extern "C" fn snapshot(c: *const Candle, n: usize, out: *mut f64) {
    let s = indicators::compute(from_raw_parts(c, n));
    from_raw_parts_mut(out, 25).copy_from_slice(&[s.rsi, s.rsi_prev, s.ema20, s.ema50, s.ema200, s.ema20_prev, s.ema50_prev, s.macd_hist, s.macd_hist_prev, s.macd_hist_prev2,
        s.macd_line, s.macd_signal, s.bb_upper, s.bb_lower, s.bb_middle, s.stoch_k, s.stoch_k_prev, s.stoch_d, s.atr, s.volume, s.volume_avg20, s.close, s.vwap_dist, s.ha as u8 as f64, s.obv as u8 as f64]);
}

fn context(code: f64) -> Context { match code as i32 { 0 => Context { risk: Risk::On, available: true }, 1 => Context { risk: Risk::Neutral, available: true }, 2 => Context { risk: Risk::Off, available: true }, _ => NO_CONTEXT } }

/// BTC context code for `scan`: 0 risk-on, 1 neutral, 2 risk-off, 3 unavailable.
/// # Safety
/// Candle pointers must be valid for their lengths.
#[no_mangle]
pub unsafe extern "C" fn btc_context(h1: *const Candle, n1: usize, h4: *const Candle, n4: usize, short: i32) -> f64 {
    let c = market_context(from_raw_parts(h1, n1), from_raw_parts(h4, n4), short != 0);
    if c.available { c.risk as u8 as f64 } else { 3.0 }
}

/// `p`: price, now, funding code, LONG context, SHORT context, BTC gate code, LSR recency (<0 = off), perpetual flag.
/// Writes 27 f64. Returns 0 when there is no result.
/// # Safety
/// Candle pointers must be valid for their lengths, `p` for 8 and `out` for 27 f64.
#[no_mangle]
pub unsafe extern "C" fn scan_one(m15: *const Candle, n15: usize, h1: *const Candle, n1: usize, h4: *const Candle, n4: usize, p: *const f64, out: *mut f64) -> i32 {
    let p = from_raw_parts(p, 8);
    let x = Inputs {
        m15: from_raw_parts(m15, n15), h1: from_raw_parts(h1, n1), h4: from_raw_parts(h4, n4), price: p[0], now: p[1],
        funding: match p[2] as i32 { 1 => Funding::ExtremeShort, 2 => Funding::ExtremeLong, 3 => Funding::Other, _ => Funding::Missing },
        context: context(p[3]),
        gate: match p[5] as i32 { 0 => BtcGate::Off, 2 => BtcGate::Above, 3 => BtcGate::Below, _ => BtcGate::Unavailable },
        lsr_recency: (p[6] >= 0.0).then_some(p[6] as usize),
    };
    let Some(d) = (if p[7] != 0.0 { scan_perpetual(&x, context(p[4])) } else { scan(&x, false) }) else { return 0 };
    let mut o = [0.0; 27];
    o[..20].copy_from_slice(&[d.short as u8 as f64, d.setup as u8 as f64, d.score, d.tier as u8 as f64, d.blockers as f64, d.entry_type as u8 as f64, d.entry, d.stop, d.target1, d.target2, d.rr1, d.rr2,
        d.trend as u8 as f64, d.event as u8 as f64, d.pattern.kind as u8 as f64, d.pattern.status as u8 as f64, d.pattern.confidence, d.regime as u8 as f64, d.conflict as u8 as f64, 0.0]);
    o[20..].copy_from_slice(&d.evidence);
    from_raw_parts_mut(out, 27).copy_from_slice(&o);
    1
}
