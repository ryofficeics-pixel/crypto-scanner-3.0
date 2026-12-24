import { describe, expect, it } from "vitest";
import { instrumentKey } from "@/lib/market/types";
import { countGaps, parseCandle, parseSpotInstrument, sanitizeCandles } from "@/lib/market/binance";
import { buildBinanceUniverse } from "@/lib/market/futures/binance-usdm";
import { buildGateUniverse, parseGateCandle } from "@/lib/market/futures/gate-usdt";
import { validateFuturesPrice } from "@/lib/signals/derivatives";
import { binanceExchangeInfo, binancePremium, binanceTickers, gateContracts, gateTickers } from "../fixtures/futures-payloads";
import { candle } from "../helpers";

describe("instrument identity", () => {
  it("never collides spot and perpetual instruments with the same symbol", () => {
    const spot = instrumentKey({ exchange: "BINANCE", marketType: "SPOT", symbol: "BTCUSDT" });
    const perp = instrumentKey({ exchange: "BINANCE", marketType: "USDT_PERPETUAL", symbol: "BTCUSDT" });
    const gatePerp = instrumentKey({ exchange: "GATE", marketType: "USDT_PERPETUAL", symbol: "BTCUSDT" });
    expect(new Set([spot, perp, gatePerp]).size).toBe(3);
  });

  it("parses spot filters", () => {
    const instrument = parseSpotInstrument({ symbol: "BTCUSDT", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", filters: [{ filterType: "PRICE_FILTER", tickSize: "0.01" }, { filterType: "LOT_SIZE", stepSize: "0.00001", minQty: "0.00001" }, { filterType: "NOTIONAL", minNotional: "5" }] })!;
    expect(instrument).toMatchObject({ marketType: "SPOT", tickSize: 0.01, stepSize: 0.00001, minNotional: 5 });
  });
});

describe("Binance USD-M universe", () => {
  const universe = buildBinanceUniverse(binanceExchangeInfo, binanceTickers, binancePremium, []);
  it("keeps only trading USDT-settled perpetuals with valid tickers", () => {
    expect(universe.tickers.map((ticker) => ticker.instrument.symbol)).toEqual(["BTCUSDT"]);
    const reasons = Object.fromEntries(universe.excluded.map((item) => [item.symbol, item.reason]));
    expect(reasons.BTCUSDT_261225).toContain("CURRENT_QUARTER");
    expect(reasons.OLDUSDT).toContain("SETTLING");
    expect(reasons.USDCUSDT).toBe("stablecoin base asset");
    expect(reasons.ETHBUSD).toBe("not USDT-settled");
  });
  it("separates last, mark and index prices", () => {
    const btc = universe.tickers[0];
    expect(btc).toMatchObject({ lastPrice: 47000.1, markPrice: 47001, indexPrice: 46990, fundingRate: 0.0001 });
    expect(btc.instrument).toMatchObject({ tickSize: 0.1, stepSize: 0.001, minNotional: 100, marketType: "USDT_PERPETUAL" });
  });
});

describe("Gate USDT perpetual universe", () => {
  const universe = buildGateUniverse(gateContracts, gateTickers);
  it("excludes delisting, pre-market and contracts without a multiplier", () => {
    expect(universe.tickers.map((ticker) => ticker.instrument.nativeSymbol)).toEqual(["BTC_USDT"]);
    const reasons = Object.fromEntries(universe.excluded.map((item) => [item.symbol, item.reason]));
    expect(reasons.DEAD_USDT).toBe("in delisting");
    expect(reasons.NEW_USDT).toBe("pre-market contract");
    expect(reasons.NOMULT_USDT).toBe("missing contract multiplier");
  });
  it("normalizes the symbol, contract size, funding schedule and book", () => {
    const btc = universe.tickers[0];
    expect(btc.instrument).toMatchObject({ symbol: "BTCUSDT", nativeSymbol: "BTC_USDT", contractSize: 0.0001, exchange: "GATE" });
    expect(btc).toMatchObject({ fundingIntervalHours: 8, nextFundingTime: 1797724800000, bid: 47090.4, ask: 47090.5, takerFeeRate: 0.00075 });
  });
  it("converts contract volume to base volume and computes close time", () => {
    const parsed = parseGateCandle({ t: 1797714000, o: "1", h: "2", l: "0.5", c: "1.5", v: 1000, sum: "1500" }, "1h", 0.0001)!;
    expect(parsed.volume).toBeCloseTo(0.1, 12);
    expect(parsed.closeTime).toBe(1797714000 * 1000 + 3_600_000 - 1);
    expect(parsed.quoteVolume).toBe(1500);
    expect(parseGateCandle({ t: 1, o: "1", h: "0.9", l: "0.5", c: "1", v: 1 }, "1h", 1)).toBeNull();
  });
});

describe("candle hygiene", () => {
  it("drops open candles, duplicates and out-of-order rows without filling gaps", () => {
    const rows = [candle(0, 100), candle(1, 101), candle(1, 101), candle(0, 99), candle(3, 102), candle(4, 103)];
    const now = candle(4, 103).closeTime; // candle 4 still open at this instant
    const result = sanitizeCandles(rows, now);
    expect(result.candles.map((item) => item.close)).toEqual([100, 101, 102]);
    expect(result).toMatchObject({ duplicates: 1, outOfOrder: 1, open: 1 });
    expect(countGaps(result.candles, "1h")).toBe(1);
  });
  it("rejects invalid OHLC rows and keeps optional provider fields", () => {
    expect(parseCandle([0, "1", "0.9", "0.8", "1", "10", 59_999])).toBeNull();
    expect(parseCandle([0, "1", "1.2", "0.8", "1", "-1", 59_999])).toBeNull();
    expect(parseCandle([0, "1", "1.2", "0.8", "1", "10", 59_999, "10.5", 42, "4"])).toMatchObject({ quoteVolume: 10.5, trades: 42, takerBuyVolume: 4 });
  });
});

describe("perpetual price validation", () => {
  const ticker = buildGateUniverse(gateContracts, gateTickers).tickers[0];
  it("rejects a last price far from mark", () => {
    expect(validateFuturesPrice({ ...ticker, lastPrice: ticker.markPrice! * 1.05 }).ok).toBe(false);
    expect(validateFuturesPrice(ticker).status).toBe("VALIDATED");
    expect(validateFuturesPrice({ ...ticker, markPrice: null }).status).toBe("MARK_UNAVAILABLE");
  });
});
