import { describe, expect, it } from "vitest";
import { parseGateSpotCandle, parseGateSpotSnapshot, toGatePair } from "@/lib/market/gate-spot";

describe("Gate spot adapter", () => {
  it("maps symbols to Gate pairs and rejects invalid symbols", () => {
    expect(toGatePair("ZEREBROUSDT")).toBe("ZEREBRO_USDT");
    expect(() => toGatePair("bad")).toThrow();
  });

  it("parses [t, quote, close, high, low, open, base, closed] rows and rejects open or inconsistent candles", () => {
    const candle = parseGateSpotCandle(["1797696000", "1240182.1", "0.5217", "0.558", "0.5184", "0.5523", "2327331.8", "true"], "4h")!;
    expect(candle).toMatchObject({ openTime: 1797696000_000, open: 0.5523, high: 0.558, low: 0.5184, close: 0.5217, volume: 2327331.8, quoteVolume: 1240182.1 });
    expect(candle.closeTime).toBe(1797696000_000 + 14_400_000 - 1);
    expect(parseGateSpotCandle(["1797696000", "1", "0.5", "0.6", "0.4", "0.5", "1", "false"], "4h")).toBeNull();
    expect(parseGateSpotCandle(["1797696000", "1", "0.7", "0.6", "0.4", "0.5", "1", "true"], "4h")).toBeNull();
    expect(parseGateSpotCandle(["x"], "4h")).toBeNull();
  });

  it("builds a GATE spot instrument and fails closed on untradable pairs or missing prices", () => {
    const meta = { id: "EVAA_USDT", base: "EVAA", quote: "USDT", fee: "0.2", trade_status: "tradable", precision: 4, amount_precision: 1 };
    const ticker = [{ currency_pair: "EVAA_USDT", last: "0.5062", highest_bid: "0.5061", lowest_ask: "0.5065", quote_volume: "7643926.7", change_percentage: "-19.44" }];
    const snapshot = parseGateSpotSnapshot("EVAAUSDT", meta, ticker);
    expect(snapshot.instrument).toMatchObject({ exchange: "GATE", marketType: "SPOT", symbol: "EVAAUSDT", nativeSymbol: "EVAA_USDT" });
    expect(snapshot.takerFeeRate).toBeCloseTo(0.002);
    expect(snapshot.lastPrice).toBe(0.5062);
    expect(() => parseGateSpotSnapshot("EVAAUSDT", { ...meta, trade_status: "untradable" }, ticker)).toThrow(/not tradable/);
    expect(() => parseGateSpotSnapshot("EVAAUSDT", meta, [{ ...ticker[0], last: "0" }])).toThrow(/no valid price/);
  });
});
