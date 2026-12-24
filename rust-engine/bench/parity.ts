/** Compares the Rust engine (WASM build) with the production TypeScript engine, bit for bit. Exits 1 on any difference. */
import { computeIndicators } from "@/lib/indicators";
import { computeMarketContext, scanPerpetual, scanSymbol, type ScanResult } from "@/lib/scoring";
import type { Candle } from "@/lib/market/types";
import type { FundingRate } from "@/lib/futures";
import { loadHistory, loadScreen, parseSymbol, type Tf } from "./common";
import { Engine, SETUPS, TIERS } from "./wasm";

const engine = new Engine();
const TREND = ["range", "up", "down"], EVENT = ["NONE", "BOS_BULLISH", "BOS_BEARISH", "CHOCH_BULLISH", "CHOCH_BEARISH"], ENTRY = ["MARKET", "LIMIT", "WAIT_FOR_CONFIRMATION"];
const PATTERN = ["none", "double_bottom", "double_top", "triangle_compression", "head_and_shoulders", "inverse_head_and_shoulders", "ascending_wedge", "descending_wedge"];
const MIRROR = ["none", "double_top", "double_bottom", "triangle_compression", "inverse_head_and_shoulders", "head_and_shoulders", "descending_wedge", "ascending_wedge"];
const REGIME = ["trending", "ranging", "mean_reverting", "volatile", "calm"], RISK = ["RISK_ON", "NEUTRAL", "RISK_OFF"], PSTATUS = ["NONE", "FORMING", "CONFIRMED", "FAILED"];
const BLOCKERS = [/^Fresh listing/, /^Confirmed 4h structure/, /^Confirmed .* pattern/, /^Insufficient evidence/, /^BTC daily/, /^Trade plan failed/, /^Nearest realistic/];
let compared = 0;
const counts: Record<string, number> = {};
const differences: string[] = [];
function check(label: string, field: string, a: unknown, b: unknown) {
  compared++;
  if (!Object.is(a, b) && !(a === 0 && b === 0) && differences.push(`${label} ${field}: ts=${a} rust=${b}`) > 20) finish();
}
function finish(): never {
  console.log(JSON.stringify({ fieldsCompared: compared, differences: differences.length, cases: counts }));
  differences.slice(0, 20).forEach((d) => console.log(d));
  process.exit(differences.length ? 1 : 0);
}
const nan = (v: number | null) => v ?? NaN;

function indicators(label: string, candles: Candle[]) {
  const s = computeIndicators(candles);
  const r = engine.snapshot(0, engine.load(0, candles));
  const ts = [s.rsi, s.rsiPrev, s.ema20, s.ema50, s.ema200, s.ema20Prev, s.ema50Prev, s.macdHist, s.macdHistPrev, s.macdHistPrev2, s.macdLine, s.macdSignal, s.bbUpper, s.bbLower, s.bbMiddle, s.stochRsiK, s.stochRsiKPrev, s.stochRsiD, s.atr, s.volume, s.volumeAvg20, s.close, s.vwapDist];
  ts.forEach((v, i) => check(label, `indicator[${i}]`, nan(v), r[i]));
  check(label, "ha", s.haTrend, [null, "bullish", "bearish", "transitioning"][r[23]]);
  check(label, "obv", s.obvDivergence, [null, "bullish", "bearish"][r[24]]);
  counts.indicators = (counts.indicators ?? 0) + 1;
}

function decision(label: string, t: ScanResult | null, r: Float64Array | null) {
  if (!t || !r) { check(label, "null", t === null, r === null); return; }
  const short = r[0] === 1;
  check(label, "setup", t.setup.type, SETUPS[r[1]]);
  check(label, "score", t.setup.qualityScore, r[2]);
  check(label, "tier", t.tier, TIERS[r[3]]);
  check(label, "blockers", t.setup.blockers.reduce((bits, text) => bits | 1 << BLOCKERS.findIndex((re) => re.test(text)), 0), r[4]);
  check(label, "entryType", t.entryType, ENTRY[r[5]]);
  ([["entry", 6], ["stopLoss", 7], ["takeProfit1", 8], ["takeProfit2", 9], ["riskRewardT1", 10], ["riskRewardT2", 11]] as const).forEach(([k, i]) => check(label, k, t[k], r[i]));
  check(label, "trend", t.trend4h, short ? ["range", "down", "up"][r[12]] : TREND[r[12]]);
  check(label, "event", t.structureEvent, short ? EVENT[[0, 2, 1, 4, 3][r[13]]] : EVENT[r[13]]);
  check(label, "pattern", t.pattern.type, (short ? MIRROR : PATTERN)[r[14]]);
  check(label, "patternStatus", t.pattern.status, PSTATUS[r[15]]);
  check(label, "patternConfidence", t.pattern.confidence, r[16]);
  check(label, "regime", t.regime.regime, REGIME[r[17]]);
  Object.values(t.setup.evidenceFamilies).forEach((v, i) => check(label, `evidence[${i}]`, v, r[20 + i]));
  counts[`${t.setup.type}/${t.tier}`] = (counts[`${t.setup.type}/${t.tier}`] ?? 0) + 1;
}

const FUNDING: Array<FundingRate | undefined> = [undefined, { symbol: "X", fundingRate: -0.2, signal: "extreme_short" }, { symbol: "X", fundingRate: 0.2, signal: "extreme_long" }, { symbol: "X", fundingRate: 0, signal: "neutral" }];
function symbol(label: string, c: Tf, btc: Tf | null, price: number, now: number, variant: number) {
  const contexts = btc ? { LONG: computeMarketContext(btc), SHORT: computeMarketContext(btc, "SHORT") } : {};
  const code = (short: boolean) => (btc ? engine.context(btc, short) : 3);
  const [long, short] = [code(false), code(true)];
  if (btc) { check(label, "context", contexts.LONG!.riskMode, RISK[long]); check(label, "contextShort", contexts.SHORT!.riskMode, RISK[short]); }
  const funding = variant % 4, gate = 1 + variant % 3;
  const btcRegime = gate === 1 ? null : { aboveSma100: gate === 2, close: 1, sma100: 1, asOf: now };
  const meta = { priceChangePercent: 0, quoteVolume: 1e7, priceValidation: { price, priceSource: "completed_candle" as const, binancePrice: null, gatePrice: null, priceDiscrepancyPct: null, priceValidated: false, priceValidationStatus: "BINANCE_ONLY" as const } };
  const base = { price, now, funding, long, short };
  decision(`${label} spot`, scanSymbol(label, c, meta, { marketContext: contexts.LONG, funding: FUNDING[funding], now, btcRegime }), engine.scan(c, { ...base, gate, lsr: -1, perp: false }));
  decision(`${label} perp`, scanPerpetual(label, c, meta, { contexts, funding: FUNDING[funding], now }), engine.scan(c, { ...base, gate: 0, lsr: 6, perp: true }));
}

const { raw, tickers, capturedAt } = loadScreen();
const btc = parseSymbol(raw.BTCUSDT, capturedAt);
tickers.forEach((t, i) => {
  const c = parseSymbol(raw[t.symbol], capturedAt);
  (["15m", "1h", "4h"] as const).forEach((tf, k) => {
    const candles = [c.m15, c.h1, c.h4][k];
    const n = engine.parse(0, raw[t.symbol][tf], capturedAt);
    check(t.symbol, `parsed ${tf}`, candles.length, n);
    const m = engine.candles(0, n);
    candles.forEach((x, j) => [x.openTime, x.open, x.high, x.low, x.close, x.volume, x.closeTime, x.quoteVolume!].forEach((v, f) => check(t.symbol, `candle ${tf}`, v, m[j * 8 + f])));
    indicators(`${t.symbol} ${tf}`, candles);
    // Truncated history: every warm-up boundary is reached somewhere.
    indicators(`${t.symbol} ${tf} short`, candles.slice(-(i % 210)));
  });
  symbol(t.symbol, c, btc, t.lastPrice, capturedAt, i);
  // New listings: little history on every timeframe, no BTC context.
  const k = 2 + i % 120;
  symbol(`${t.symbol} new`, { m15: c.m15.slice(-k), h1: c.h1.slice(-Math.ceil(k / 2) - 1), h4: c.h4.slice(-Math.ceil(k / 4) - 1) }, null, t.lastPrice, capturedAt, i);
  // Damaged but structurally valid history: missing bars, dead volume, a 6x spike.
  const damage = (x: Candle[]) => x.filter((_, j) => j % 17 !== 3).map((q, j) => (j % 5 === 0 ? { ...q, volume: 0 } : j === 180 ? { ...q, high: q.high * 6 } : q));
  symbol(`${t.symbol} damaged`, { m15: damage(c.m15), h1: damage(c.h1), h4: damage(c.h4) }, btc, t.lastPrice, capturedAt, i + 1);
});
// Many market states: 10 majors, a point in time every 2 days.
const data = loadHistory();
const at = (x: Candle[], time: number) => { const end = x.findIndex((q) => q.closeTime > time); return x.slice(Math.max(0, (end < 0 ? x.length : end) - 250), end < 0 ? x.length : end); };
let v = 0;
for (let time = data.start + 45 * 864e5; time <= data.end; time += 2 * 864e5) {
  const cut = (s: string): Tf => { const q = data.series.get(s)!; return { m15: at(q.m15, time), h1: at(q.h1, time), h4: at(q.h4, time) }; };
  const bench = cut("BTCUSDT");
  for (const s of data.series.keys()) { const c = cut(s); symbol(`${s}@${time}`, c, bench, c.h1.at(-1)!.close, time, v++); }
}
finish();
