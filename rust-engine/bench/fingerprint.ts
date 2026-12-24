/** Hash of complete engine outputs on the captured data. Run on two commits: equal hashes = identical signals. */
import { createHash } from "node:crypto";
import { computeMarketContext, scanPerpetual, scanSymbol } from "@/lib/scoring";
import { sampleBreadth } from "@/lib/analytics/breadth";
import { runBacktest } from "@/research/backtest/runner";
import { loadHistory, loadScreen, parseSymbol } from "./common";

const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
const part = process.argv[2] ?? "screen";
if (part === "screen") {
  const { raw, tickers, capturedAt } = loadScreen();
  const btc = parseSymbol(raw.BTCUSDT, capturedAt);
  const contexts = { LONG: computeMarketContext(btc), SHORT: computeMarketContext(btc, "SHORT") };
  const benchmark = { symbol: "BTCUSDT", ...btc };
  const btcRegime = { aboveSma100: true, close: 1, sma100: 1, asOf: capturedAt };
  const all = tickers.map((t) => ({ t, c: parseSymbol(raw[t.symbol], capturedAt) })).filter(({ c }) => c.h1.length > 1 && c.h4.length > 1);
  const meta = (t: (typeof all)[number]) => ({ priceChangePercent: t.t.priceChangePercent, quoteVolume: t.t.quoteVolume, livePrice: t.t.lastPrice });
  const spot = all.map((x) => scanSymbol(x.t.symbol, x.c, meta(x), { marketContext: contexts.LONG, benchmark, btcRegime, now: capturedAt }));
  const perp = all.map((x) => scanPerpetual(x.t.symbol, x.c, meta(x), { contexts, benchmark, now: capturedAt }));
  console.log("candles", sha(all.map((x) => x.c)), "spot", spot.length, sha(spot), "perp", perp.length, sha(perp), "breadth", sha(sampleBreadth(all.map((x) => x.c), btc)));
} else {
  const market = part === "perp" ? "USDT_PERPETUAL" as const : "SPOT" as const;
  const started = performance.now();
  const report = runBacktest(loadHistory(market), { stepHours: 12, warmupDays: 45, deepScanCount: 25, portfolio: { initialEquity: 10_000, riskPerTrade: 0.01, maxConcurrentPositions: 4 }, seed: "bench", ablations: [], splits: { train: 0.6, validation: 0.8 }, folds: 4, rules: { btcRegimeGate: false } });
  console.log("backtest", market, "signals", report.trades.length, sha(report), `${Math.round(performance.now() - started)}ms`);
}
