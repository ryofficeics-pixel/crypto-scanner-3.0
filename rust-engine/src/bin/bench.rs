//! Native side of the comparison: `bench <data dir>` prints one JSON line per workload; also writes `native.json` for parity.
use scanner_engine::{backtesting::*, indicators, market_data::*, market_regime::*, ranking::*, screening::*, stream::Book};
use serde::Deserialize;
use std::{collections::HashMap, fs, hint::black_box, time::Instant};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTicker { symbol: String, last_price: f64, price_change_percent: f64, quote_volume: f64, short_term_change_percent: Option<f64> }
#[derive(Deserialize)]
struct Screen { #[serde(rename = "capturedAt")] captured_at: f64, tickers: Vec<RawTicker>, raw: HashMap<String, HashMap<String, String>> }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCandle { open_time: f64, open: f64, high: f64, low: f64, close: f64, volume: f64, close_time: f64, quote_volume: Option<f64> }
#[derive(Deserialize)]
struct History { start: f64, end: f64, history: HashMap<String, HashMap<String, Vec<RawCandle>>> }
#[derive(Deserialize)]
struct Stream { messages: Vec<String> }

fn peak_kb() -> u64 { fs::read_to_string("/proc/self/status").unwrap().lines().find(|l| l.starts_with("VmHWM")).unwrap().split_whitespace().nth(1).unwrap().parse().unwrap() }
fn now_kb() -> u64 { fs::read_to_string("/proc/self/status").unwrap().lines().find(|l| l.starts_with("VmRSS")).unwrap().split_whitespace().nth(1).unwrap().parse().unwrap() }

fn measure<T>(name: &str, n: usize, runs: usize, mut f: impl FnMut() -> T) {
    let _ = fs::write("/proc/self/clear_refs", "5"); // reset peak RSS
    let before = now_kb();
    let t = Instant::now();
    black_box(f());
    let cold = t.elapsed().as_secs_f64() * 1e3;
    for _ in 0..2 { black_box(f()); }
    let mut ms: Vec<f64> = (0..runs).map(|_| { let t = Instant::now(); black_box(f()); t.elapsed().as_secs_f64() * 1e3 }).collect();
    ms.sort_by(f64::total_cmp);
    let q = |p: f64| ms[((p * runs as f64).ceil() as usize).clamp(1, runs) - 1];
    println!(r#"{{"name":"{name}","n":{n},"cold":{cold:.3},"p50":{:.3},"p95":{:.3},"peakExtraMB":{:.1}}}"#, q(0.5), q(0.95), peak_kb().saturating_sub(before) as f64 / 1024.0);
}

fn main() {
    let dir = std::env::args().nth(1).unwrap_or_else(|| "research/artifacts/bench".into());
    let s: Screen = serde_json::from_slice(&fs::read(format!("{dir}/screen.json")).unwrap()).unwrap();
    let now = s.captured_at;
    let payload = |i: usize| { let r = &s.raw[&s.tickers[i % s.tickers.len()].symbol]; ["15m", "1h", "4h"].map(|k| r[k].as_bytes()) };
    let parse3 = |i: usize| payload(i).map(|b| parse_klines(b, now, 250).unwrap());
    let btc = { let r = &s.raw["BTCUSDT"]; ["1h", "4h"].map(|k| parse_klines(r[k].as_bytes(), now, 250).unwrap()) };
    let (long, short) = (market_context(&btc[0], &btc[1], false), market_context(&btc[0], &btc[1], true));
    let decide = |c: &[Vec<Candle>; 3], price: f64| scan_perpetual(&Inputs { m15: &c[0], h1: &c[1], h4: &c[2], price, now, funding: Funding::Missing, context: long, gate: BtcGate::Off, lsr_recency: Some(6) }, short);
    let parsed: Vec<[Vec<Candle>; 3]> = (0..s.tickers.len()).map(parse3).collect();
    let price = |i: usize| s.tickers[i % s.tickers.len()].last_price;

    measure("parse", 500, 9, || (0..500).map(|i| parse3(i)[0].len()).sum::<usize>());
    measure("indicators", 500, 9, || (0..500).map(|i| parsed[i].iter().map(|c| indicators::compute(c).rsi).sum::<f64>()).sum::<f64>());
    for n in [50, 100, 500, 1000, 3000] {
        measure("screen", n, 9, || (0..n).filter(|&i| decide(&parse3(i), price(i)).is_some_and(|d| d.tier != Tier::None)).count());
    }
    for n in [500, 3000] {
        use rayon::prelude::*;
        measure("screen-parallel", n, 9, || (0..n).into_par_iter().filter(|&i| decide(&parse3(i), price(i)).is_some_and(|d| d.tier != Tier::None)).count());
    }
    let tickers = |n: usize| (0..n).map(|i| { let t = &s.tickers[i % s.tickers.len()]; Ticker { symbol: if i < s.tickers.len() { t.symbol.clone() } else { format!("{}{}", i, t.symbol) }, last_price: t.last_price, change_24h: t.price_change_percent, quote_volume: t.quote_volume, change_1h: t.short_term_change_percent.unwrap_or(f64::NAN) } }).collect::<Vec<_>>();
    let real = tickers(s.tickers.len());
    let many = tickers(3000);
    measure("rank", 3000, 25, || rank_candidates(&many, 100, 3, "bench"));

    if let Ok(text) = fs::read(format!("{dir}/stream.json")) {
        let stream: Stream = serde_json::from_slice(&text).unwrap();
        // Fresh book per pass so every pass applies the same events.
        measure("stream", stream.messages.len() * 100, 9, || (0..100).map(|_| { let mut b = Book::new(1000); for m in &stream.messages { black_box(b.apply(m.as_bytes())); } b.symbols() }).sum::<usize>());
    }

    let h: History = serde_json::from_slice(&fs::read(format!("{dir}/history.json")).unwrap()).unwrap();
    let mut names: Vec<&String> = h.history.keys().collect();
    names.sort();
    let candles = |v: &Vec<RawCandle>| v.iter().map(|c| Candle { open_time: c.open_time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, close_time: c.close_time, quote_volume: c.quote_volume.unwrap_or(f64::NAN) }).collect::<Vec<_>>();
    let series: Vec<Series> = names.iter().map(|n| { let r = &h.history[*n]; Series { symbol: n.to_string(), m15: candles(&r["15m"]), h1: candles(&r["1h"]), h4: candles(&r["4h"]) } }).collect();
    let (start, step) = (h.start + 45.0 * 864e5, 12.0 * 36e5);
    let mut out = Vec::new();
    for perp in [false, true] {
        let costs = Costs { fee: if perp { 0.0005 } else { 0.001 }, slippage: 0.0005, expiry_bars: 24, max_bars: 336 };
        let name = if perp { "backtest-perp" } else { "backtest-spot" };
        measure(name, 1, 5, || run(&series, start, h.end, step, perp, &costs, false).len());
        measure(&format!("{name}-parallel"), 1, 5, || run(&series, start, h.end, step, perp, &costs, true).len());
        for t in run(&series, start, h.end, step, perp, &costs, true) { out.push(serde_json::json!([perp, t.time, series[t.symbol].symbol, t.decision.short, t.decision.score, t.decision.entry, t.decision.stop, t.decision.target1, format!("{:?}", t.outcome), t.net_pct])); }
    }
    let ranking: Vec<_> = rank_candidates(&real, 100, 3, "bench").into_iter().map(|(i, score)| serde_json::json!([real[i].symbol, score])).collect();
    let mut results: Vec<(String, Tier, f64)> = (0..s.tickers.len()).filter_map(|i| decide(&parsed[i], price(i)).map(|d| (s.tickers[i].symbol.clone(), d.tier, d.score))).collect();
    rank_results(&mut results);
    let results: Vec<_> = results.into_iter().map(|r| serde_json::json!([r.0, format!("{:?}", r.1), r.2])).collect();
    fs::write(format!("{dir}/native.json"), serde_json::json!({ "trades": out, "ranking": ranking, "results": results }).to_string()).unwrap();
}
