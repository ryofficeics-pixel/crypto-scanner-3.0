// Small, hand-trimmed shapes of public provider payloads (field names as documented/observed 2026-12-19).
export const binanceExchangeInfo = {
  symbols: [
    { symbol: "BTCUSDT", contractType: "PERPETUAL", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", marginAsset: "USDT", onboardDate: 1569398400000,
      filters: [{ filterType: "PRICE_FILTER", tickSize: "0.10" }, { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001" }, { filterType: "MIN_NOTIONAL", notional: "100" }] },
    { symbol: "BTCUSDT_261225", contractType: "CURRENT_QUARTER", status: "TRADING", baseAsset: "BTC", quoteAsset: "USDT", marginAsset: "USDT", filters: [] },
    { symbol: "OLDUSDT", contractType: "PERPETUAL", status: "SETTLING", baseAsset: "OLD", quoteAsset: "USDT", marginAsset: "USDT", filters: [] },
    { symbol: "USDCUSDT", contractType: "PERPETUAL", status: "TRADING", baseAsset: "USDC", quoteAsset: "USDT", marginAsset: "USDT", filters: [] },
    { symbol: "ETHBUSD", contractType: "PERPETUAL", status: "TRADING", baseAsset: "ETH", quoteAsset: "BUSD", marginAsset: "BUSD", filters: [] },
  ],
};
export const binanceTickers = [{ symbol: "BTCUSDT", lastPrice: "47000.1", quoteVolume: "1000000000", priceChangePercent: "2.5" }];
export const binancePremium = [{ symbol: "BTCUSDT", markPrice: "47001", indexPrice: "46990", lastFundingRate: "0.0001", nextFundingTime: 1797724800000, time: 1797723000000 }];

export const gateContracts = [
  { name: "BTC_USDT", status: "trading", in_delisting: false, is_pre_market: false, type: "direct", quanto_multiplier: "0.0001", order_price_round: "0.1", order_size_min: 1, funding_interval: 28800, funding_next_apply: 1797724800, taker_fee_rate: "0.00075", maker_fee_rate: "-0.0001", launch_time: 1574035200 },
  { name: "DEAD_USDT", status: "trading", in_delisting: true, is_pre_market: false, type: "direct", quanto_multiplier: "1" },
  { name: "NEW_USDT", status: "trading", in_delisting: false, is_pre_market: true, type: "direct", quanto_multiplier: "1" },
  { name: "NOMULT_USDT", status: "trading", in_delisting: false, is_pre_market: false, type: "direct" },
];
export const gateTickers = [
  { contract: "BTC_USDT", last: "47090.1", mark_price: "47091.28", index_price: "47110.09", funding_rate: "0.0000912", volume_24h_quote: "2825089056", change_percentage: "3.03", highest_bid: "47090.4", lowest_ask: "47090.5", cur_time: 1797722972364 },
  { contract: "NOMULT_USDT", last: "1", volume_24h_quote: "10", change_percentage: "0" },
];
