//! Kline parsing, validation, sanitizing, gap counting, aggregation (`lib/market/binance.ts`, `research/signals/bulk-data.ts`).
use serde::de::{Deserialize, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use std::fmt;

/// Eight f64 so one candle is one cache line and can be shared with WASM memory. `quote_volume` is NaN when absent.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Candle {
    pub open_time: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub close_time: f64,
    pub quote_volume: f64,
}

/// JavaScript `Number(value)` for the JSON scalars exchanges send; anything else becomes NaN and is rejected.
struct Cell(f64);

impl<'de> Deserialize<'de> for Cell {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Cell;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str("a scalar") }
            fn visit_f64<E>(self, v: f64) -> Result<Cell, E> { Ok(Cell(v)) }
            fn visit_u64<E>(self, v: u64) -> Result<Cell, E> { Ok(Cell(v as f64)) }
            fn visit_i64<E>(self, v: i64) -> Result<Cell, E> { Ok(Cell(v as f64)) }
            fn visit_bool<E>(self, v: bool) -> Result<Cell, E> { Ok(Cell(v as u8 as f64)) }
            fn visit_unit<E>(self) -> Result<Cell, E> { Ok(Cell(0.0)) }
            fn visit_str<E>(self, v: &str) -> Result<Cell, E> {
                let t = v.trim();
                Ok(Cell(if t.is_empty() { 0.0 } else { t.parse().unwrap_or(f64::NAN) }))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Cell, A::Error> {
                while a.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Cell(f64::NAN))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Cell, A::Error> {
                while a.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Cell(f64::NAN))
            }
        }
        d.deserialize_any(V)
    }
}

/// One kline row; `None` when it is not an array or fails validation.
struct Row(Option<Candle>);

impl<'de> Deserialize<'de> for Row {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Row;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result { f.write_str("a kline row") }
            fn visit_f64<E>(self, _: f64) -> Result<Row, E> { Ok(Row(None)) }
            fn visit_u64<E>(self, _: u64) -> Result<Row, E> { Ok(Row(None)) }
            fn visit_i64<E>(self, _: i64) -> Result<Row, E> { Ok(Row(None)) }
            fn visit_bool<E>(self, _: bool) -> Result<Row, E> { Ok(Row(None)) }
            fn visit_str<E>(self, _: &str) -> Result<Row, E> { Ok(Row(None)) }
            fn visit_unit<E>(self) -> Result<Row, E> { Ok(Row(None)) }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Row, A::Error> {
                while a.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Row(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Row, A::Error> {
                let mut v = [f64::NAN; 8];
                let mut n = 0;
                while n < 8 {
                    match a.next_element::<Cell>()? { Some(c) => v[n] = c.0, None => break }
                    n += 1;
                }
                while a.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Row(if n < 7 { None } else { validate(v) }))
            }
        }
        d.deserialize_any(V)
    }
}

fn validate(v: [f64; 8]) -> Option<Candle> {
    let [open_time, open, high, low, close, volume, close_time, quote] = v;
    if v[..7].iter().any(|x| !x.is_finite()) || open_time < 0.0 || close_time <= open_time { return None; }
    if open <= 0.0 || high <= 0.0 || low <= 0.0 || close <= 0.0 || volume < 0.0 { return None; }
    if high < open || high < close || low > open || low > close { return None; }
    let quote_volume = if quote.is_finite() && quote >= 0.0 { quote } else { f64::NAN };
    Some(Candle { open_time, open, high, low, close, volume, close_time, quote_volume })
}

/// Completed, strictly increasing, de-duplicated candles; at most the last `limit`. `None` for a malformed payload.
pub fn parse_klines(json: &[u8], now: f64, limit: usize) -> Option<Vec<Candle>> {
    let rows: Vec<Row> = serde_json::from_slice(json).ok()?;
    let mut out: Vec<Candle> = Vec::with_capacity(rows.len());
    for c in rows.into_iter().filter_map(|r| r.0) {
        if c.close_time >= now || out.last().is_some_and(|p| c.open_time <= p.open_time) { continue; }
        out.push(c);
    }
    if out.len() > limit { out.drain(..out.len() - limit); }
    Some(out)
}

pub fn count_gaps(candles: &[Candle], interval_ms: f64) -> usize {
    candles.windows(2).map(|w| ((w[1].open_time - w[0].open_time) / interval_ms).round() as usize).filter(|s| *s > 1).map(|s| s - 1).sum()
}

/// Higher-timeframe candles from complete buckets only: a bucket missing any bar, or still open, produces nothing.
pub fn aggregate(candles: &[Candle], interval_ms: f64, bars: usize) -> Vec<Candle> {
    let span = interval_ms * bars as f64;
    let mut out = Vec::with_capacity(candles.len() / bars + 1);
    let mut i = 0;
    while i < candles.len() {
        let bucket = (candles[i].open_time / span).floor() * span;
        let len = candles[i..].iter().take_while(|c| c.open_time < bucket + span).count();
        let group = &candles[i..i + len];
        i += len;
        if len != bars || group.iter().enumerate().any(|(k, c)| c.open_time != bucket + k as f64 * interval_ms) { continue; }
        out.push(Candle {
            open_time: bucket,
            open: group[0].open,
            high: group.iter().fold(f64::MIN, |m, c| m.max(c.high)),
            low: group.iter().fold(f64::MAX, |m, c| m.min(c.low)),
            close: group[bars - 1].close,
            volume: group.iter().fold(0.0, |s, c| s + c.volume),
            close_time: bucket + span - 1.0,
            quote_volume: group.iter().fold(0.0, |s, c| s + if c.quote_volume.is_nan() { 0.0 } else { c.quote_volume }),
        });
    }
    out
}

/// Reciprocal-price mirror used for SHORT analysis.
pub fn invert(candles: &[Candle]) -> Vec<Candle> {
    candles.iter().map(|c| Candle { open: 1.0 / c.open, high: 1.0 / c.low, low: 1.0 / c.high, close: 1.0 / c.close, ..*c }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(t: u64, close_time: u64) -> String { format!(r#"[{t},"1","2","0.5","1.5","10",{close_time},"15",3,"1","1","0"]"#) }

    #[test]
    fn drops_open_duplicate_out_of_order_and_malformed_rows() {
        let json = format!(
            r#"[{},{},{},{},null,5,"x",[1,2],[300,"1","0.9","0.5","1","1",399],[300,"NaN","2","0.5","1","1",399],{}]"#,
            row(100, 199), row(100, 199), row(200, 299), row(100, 199), row(400, 499)
        );
        let c = parse_klines(json.as_bytes(), 450.0, 250).unwrap();
        assert_eq!(c.iter().map(|c| c.open_time).collect::<Vec<_>>(), [100.0, 200.0]);
        assert_eq!(c[0].quote_volume, 15.0);
        assert!(parse_klines(b"{\"code\":-1121}", 1.0, 250).is_none());
        assert!(parse_klines(b"[[1,", 1.0, 250).is_none());
    }

    #[test]
    fn aggregation_never_emits_partial_or_gapped_buckets() {
        let bar = |i: u32| Candle { open_time: i as f64 * 10.0, open: 1.0, high: 2.0 + i as f64, low: 1.0, close: i as f64 + 1.0, volume: 1.0, close_time: i as f64 * 10.0 + 9.0, quote_volume: f64::NAN };
        let all: Vec<Candle> = (0..11).map(bar).collect();
        let h = aggregate(&all, 10.0, 4);
        assert_eq!(h.len(), 2); // bars 8..=10 are an unfinished bucket
        assert_eq!((h[1].open_time, h[1].close, h[1].high, h[1].close_time), (40.0, 8.0, 9.0, 79.0));
        let gapped: Vec<Candle> = all.iter().copied().filter(|c| c.open_time != 20.0).collect();
        assert_eq!(aggregate(&gapped, 10.0, 4).len(), 1);
        assert_eq!(count_gaps(&gapped, 10.0), 1);
    }
}
