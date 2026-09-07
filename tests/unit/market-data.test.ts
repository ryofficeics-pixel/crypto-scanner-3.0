import { describe, expect, it } from "vitest";
import { fetchGateTickers, validatePrice } from "@/lib/market/gate";
import { getMarketOverview } from "@/lib/market/binance";
import { MarketDataError } from "@/lib/market/http";
import { makeCandles } from "../helpers";

describe("market data failure handling", () => {
  it("marks Gate as failed instead of hiding the failure", async () => {
    const result = await fetchGateTickers(async () => { throw new Error("offline"); });
    expect(result.health.state).toBe("failed");
    expect(result.prices.size).toBe(0);
  });

  it("returns a controlled Binance error when required overview data fails", async () => {
    const fetcher = async () => new Response("unavailable", { status: 503 });
    await expect(getMarketOverview(fetcher)).rejects.toBeInstanceOf(MarketDataError);
  });

  it("does not treat out-of-scope quote markets as malformed provider data", async () => {
    let request = 0;
    const fetcher = async () => {
      request++;
      return Response.json(request === 1
        ? [
            { symbol: "BTCUSDT", lastPrice: "100", quoteVolume: "1000000", priceChangePercent: "2" },
            { symbol: "ETHBTC", lastPrice: "0.05", quoteVolume: "100", priceChangePercent: "1" },
          ]
        : [{ symbol: "BTCUSDT", priceChangePercent: "0.5" }]);
    };
    const result = await getMarketOverview(fetcher);
    expect(result.health.state).toBe("ok");
    expect(result.tickers).toHaveLength(1);
  });

  it("does not treat non-USDT Gate markets as malformed", async () => {
    const fetcher = async () => Response.json([
      { currency_pair: "BTC_USDT", last: "100" },
      { currency_pair: "ETH_BTC", last: "0.05" },
    ]);
    const result = await fetchGateTickers(fetcher);
    expect(result.health.state).toBe("ok");
    expect(result.prices.get("BTCUSDT")).toBe(100);
  });

  it("never fabricates a fallback price", () => {
    expect(validatePrice(null, null, []).priceValidationStatus).toBe("NO_VALID_PRICE");
    expect(validatePrice(null, null, []).price).toBeNull();
  });

  it("rejects a cross-exchange price mismatch", () => {
    const result = validatePrice(100, 90, makeCandles(3));
    expect(result.priceValidationStatus).toBe("PRICE_MISMATCH");
    expect(result.priceValidated).toBe(false);
  });
});
