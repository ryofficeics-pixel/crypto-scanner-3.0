//! Market-stream state without a socket: parse, order, de-duplicate, bound and age kline events.
//! The scanner has no WebSocket feed and project rules forbid adding one; this exists to measure processing cost only.
use crate::market_data::Candle;
use serde::Deserialize;
use std::collections::{HashMap, VecDeque};

#[derive(Deserialize)]
struct Envelope<'a> { #[serde(borrow)] data: Event<'a> }
#[derive(Deserialize)]
struct Event<'a> { #[serde(rename = "E")] event_time: f64, #[serde(rename = "s")] symbol: &'a str, #[serde(borrow)] k: Kline<'a> }
#[derive(Deserialize)]
struct Kline<'a> { t: f64, #[serde(rename = "T")] close_time: f64, o: &'a str, h: &'a str, l: &'a str, c: &'a str, v: &'a str, q: &'a str, x: bool }

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Applied { Updated, Closed, Stale, Malformed }

#[derive(Default)]
pub struct Book { latest: HashMap<String, (f64, Candle, bool)>, closed: VecDeque<(String, Candle)>, capacity: usize, pub dropped: usize }

impl Book {
    pub fn new(capacity: usize) -> Self { Book { capacity, ..Default::default() } }

    /// Events at or before the symbol's last event time, and updates to an already closed candle, are ignored.
    pub fn apply(&mut self, message: &[u8]) -> Applied {
        let Ok(Envelope { data: e }) = serde_json::from_slice::<Envelope>(message) else { return Applied::Malformed };
        let n = |s: &str| s.parse::<f64>().unwrap_or(f64::NAN);
        let c = Candle { open_time: e.k.t, open: n(e.k.o), high: n(e.k.h), low: n(e.k.l), close: n(e.k.c), volume: n(e.k.v), close_time: e.k.close_time, quote_volume: n(e.k.q) };
        if !(c.open > 0.0 && c.low > 0.0 && c.close > 0.0 && c.volume >= 0.0 && c.high.is_finite() && c.high >= c.open.max(c.close) && c.low <= c.open.min(c.close)) { return Applied::Malformed; }
        match self.latest.get_mut(e.symbol) {
            Some(p) => {
                if e.event_time <= p.0 || c.open_time < p.1.open_time || (c.open_time == p.1.open_time && p.2) { return Applied::Stale; }
                *p = (e.event_time, c, e.k.x);
            }
            None => { self.latest.insert(e.symbol.to_string(), (e.event_time, c, e.k.x)); }
        }
        if !e.k.x { return Applied::Updated; }
        // Bounded queue: the oldest closed candle is dropped and counted, never silently.
        if self.closed.len() == self.capacity { self.closed.pop_front(); self.dropped += 1; }
        self.closed.push_back((e.symbol.to_string(), c));
        Applied::Closed
    }

    pub fn is_stale(&self, symbol: &str, now: f64, max_age_ms: f64) -> bool { self.latest.get(symbol).is_none_or(|p| now - p.0 > max_age_ms) }
    pub fn queued(&self) -> usize { self.closed.len() }
    pub fn symbols(&self) -> usize { self.latest.len() }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn msg(e: u64, t: u64, x: bool) -> Vec<u8> {
        format!(r#"{{"stream":"a","data":{{"e":"kline","E":{e},"s":"AUSDT","k":{{"t":{t},"T":{},"s":"AUSDT","i":"1m","o":"1","c":"1.5","h":"2","l":"0.5","v":"9","q":"9","x":{x}}}}}}}"#, t + 59_999).into_bytes()
    }
    #[test]
    fn orders_deduplicates_bounds_and_ages() {
        let mut b = Book::new(2);
        assert_eq!(b.apply(&msg(10, 0, false)), Applied::Updated);
        assert_eq!(b.apply(&msg(10, 0, false)), Applied::Stale); // duplicate
        assert_eq!(b.apply(&msg(9, 0, false)), Applied::Stale); // out of order
        assert_eq!(b.apply(&msg(20, 0, true)), Applied::Closed);
        assert_eq!(b.apply(&msg(21, 0, false)), Applied::Stale); // a closed candle never reopens
        assert_eq!(b.apply(b"{\"stream\":"), Applied::Malformed);
        assert_eq!(b.apply(br#"{"result":null,"id":1}"#), Applied::Malformed);
        for i in 1..4 { assert_eq!(b.apply(&msg(20 + i * 60_000, i * 60_000, true)), Applied::Closed); }
        assert_eq!((b.queued(), b.dropped), (2, 2));
        assert!(b.is_stale("AUSDT", 1e9, 1000.0) && b.is_stale("MISSING", 0.0, 1e9) && !b.is_stale("AUSDT", 180_100.0, 1000.0));
    }
}
