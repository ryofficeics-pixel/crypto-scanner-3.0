import type { Candle } from "./binance";
import { KLINES_LIMIT } from "./binance";
import { computeIndicators, type IndicatorSnapshot } from "./indicators";
import { computeZigZag, detectStructure, type Pivot, type StructureSnapshot } from "./zigzag";
import { findFairValueGaps, findLiquidityZones, findOrderBlocks, type LiquidityZone } from "./smc";
import { detectPattern, type PatternResult } from "./patterns";
import type { FundingRate } from "./futures";
import { classifyRegime, type RegimeSnapshot } from "./regime";
import type { PriceSource, PriceValidation, PriceValidationStatus } from "./market/types";

export const SIGNAL_VERSION = "v5.0.0";
export type Tier = "S" | "A" | "B" | "NONE";
export type SetupType = "TREND_PULLBACK" | "BREAKOUT_CONTINUATION" | "LIQUIDITY_SWEEP_REVERSAL" | "MEAN_REVERSION" | "EARLY_MOMENTUM" | "NEW_LISTING" | "NO_VALID_SETUP";
export type SetupStatus = "READY" | "WAITING_ENTRY" | "WATCH" | "INVALID" | "DEGRADED_DATA";
export type EntryType = "MARKET" | "LIMIT" | "WAIT_FOR_CONFIRMATION";
export type RiskMode = "RISK_ON" | "NEUTRAL" | "RISK_OFF";

export interface EvidenceFamilies {
  structure: number;
  trend: number;
  momentum: number;
  participation: number;
  meanReversion: number;
  derivatives: number;
  marketContext: number;
}

export interface MarketContext {
  riskMode: RiskMode;
  btcTrend1h: "up" | "down" | "range";
  btcTrend4h: "up" | "down" | "range";
  btcVolatility: "low" | "normal" | "high";
  reason: string;
}

export interface SetupQuality {
  type: SetupType;
  direction: "LONG" | "NONE";
  qualityScore: number;
  evidenceFamilies: EvidenceFamilies;
  blockers: string[];
  warnings: string[];
}

export interface SignalFlag {
  key: keyof EvidenceFamilies;
  label: string;
  weak: boolean;
  strong: boolean;
}

export interface ScanResult {
  symbol: string;
  tier: Tier;
  status: SetupStatus;
  setup: SetupQuality;
  price: number;
  signalCount: number;
  trend4h: "up" | "down" | "range";
  structureEvent: string;
  flags: SignalFlag[];
  reason: string;
  entryType: EntryType;
  entryTriggered: boolean;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  riskRewardT1: number;
  riskRewardT2: number;
  atr: number | null;
  priceChangePercent: number;
  quoteVolume: number;
  candidateReasons: string[];
  nearLiquidity: boolean;
  liquidityPrice: number | null;
  isNewListing: boolean;
  listingAgeHours: number | null;
  possibleExitLiquidity: boolean;
  athSinceListing: number | null;
  drawdownFromAthPct: number | null;
  regime: RegimeSnapshot;
  marketContext: MarketContext;
  priceSource: PriceSource;
  priceValidationStatus: PriceValidationStatus;
  priceValidated: boolean;
  binancePrice: number | null;
  gatePrice: number | null;
  priceDiscrepancyPct: number | null;
  tickerLastPrice: number | null;
  candlePolicy: "completed_only";
  pattern: PatternResult;
}

interface ScanMeta {
  priceChangePercent: number;
  quoteVolume: number;
  livePrice?: number;
  candidateReasons?: string[];
  priceValidation?: PriceValidation;
}

interface ScanOptions {
  funding?: FundingRate;
  marketContext?: MarketContext;
}

const NEUTRAL_CONTEXT: MarketContext = {
  riskMode: "NEUTRAL",
  btcTrend1h: "range",
  btcTrend4h: "range",
  btcVolatility: "normal",
  reason: "BTC context unavailable",
};

function clamp(value: number, min = 0, max = 1): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function average(values: Array<number | null>): number {
  const finite = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return finite.length === 0 ? 0 : finite.reduce((sum, value) => sum + value, 0) / finite.length;
}

function estimateListingAgeHours(m15: Candle[], h1: Candle[], h4: Candle[]): number | null {
  const now = Date.now();
  const first = m15.length < KLINES_LIMIT ? m15.at(0) : h1.length < KLINES_LIMIT ? h1.at(0) : h4.length < KLINES_LIMIT ? h4.at(0) : null;
  return first ? Math.max(0, (now - first.openTime) / 3_600_000) : null;
}

function detectExitLiquidity(isNew: boolean, candles: Candle[]) {
  const none = { possibleExitLiquidity: false, athSinceListing: null, drawdownFromAthPct: null };
  if (!isNew || candles.length < 3) return none;
  const athSinceListing = Math.max(...candles.map((candle) => candle.high));
  const firstClose = candles[0].close;
  const current = candles.at(-1)!.close;
  const pump = firstClose > 0 ? (athSinceListing - firstClose) / firstClose * 100 : 0;
  const drawdownFromAthPct = athSinceListing > 0 ? (current - athSinceListing) / athSinceListing * 100 : 0;
  return { possibleExitLiquidity: pump >= 20 && drawdownFromAthPct <= -15, athSinceListing, drawdownFromAthPct };
}

function indicatorDirection(indicator: IndicatorSnapshot): "up" | "down" | "range" {
  if (indicator.ema20 !== null && indicator.ema50 !== null) {
    if (indicator.ema20 > indicator.ema50) return "up";
    if (indicator.ema20 < indicator.ema50) return "down";
  }
  return "range";
}

export function computeMarketContext(candles: { h1: Candle[]; h4: Candle[] }): MarketContext {
  if (candles.h1.length < 20 || candles.h4.length < 20) return NEUTRAL_CONTEXT;
  const ind1h = computeIndicators(candles.h1);
  const ind4h = computeIndicators(candles.h4);
  const regime = classifyRegime(candles.h1, ind1h);
  const pivots4h = computeZigZag(candles.h4, 2.5);
  const structure4h = detectStructure(candles.h4, pivots4h);
  const btcTrend1h = indicatorDirection(ind1h);
  const btcTrend4h = structure4h.trend === "range" ? indicatorDirection(ind4h) : structure4h.trend;
  const previous = candles.h1.at(-2)?.close ?? ind1h.close;
  const change1h = previous > 0 ? (ind1h.close - previous) / previous * 100 : 0;
  const riskMode: RiskMode = (btcTrend1h === "down" && btcTrend4h === "down") || (change1h < -1.5 && regime.volatility === "high")
    ? "RISK_OFF"
    : btcTrend1h === "up" && btcTrend4h === "up" && regime.volatility !== "high" ? "RISK_ON" : "NEUTRAL";
  return {
    riskMode,
    btcTrend1h,
    btcTrend4h,
    btcVolatility: regime.volatility,
    reason: `BTC 1h ${btcTrend1h}, 4h ${btcTrend4h}, ${regime.volatility} volatility`,
  };
}

function momentumScore(ind: IndicatorSnapshot): number {
  const rsi = ind.rsi === null ? null : clamp((ind.rsi - 25) / 40);
  const rsiRecovery = ind.rsi !== null && ind.rsiPrev !== null && ind.rsi > ind.rsiPrev ? 0.7 : rsi;
  const stoch = ind.stochRsiK === null ? null : clamp(ind.stochRsiK / 70);
  const stochRecovery = ind.stochRsiK !== null && ind.stochRsiKPrev !== null && ind.stochRsiK > ind.stochRsiKPrev ? Math.max(0.65, stoch ?? 0) : stoch;
  const macd = ind.macdHist === null || ind.macdHistPrev === null ? null : ind.macdHist >= 0 ? 0.8 : ind.macdHist > ind.macdHistPrev ? 0.65 : 0.2;
  const heikin = ind.haTrend === "bullish" ? 0.8 : ind.haTrend === "transitioning" ? 0.55 : ind.haTrend === "bearish" ? 0.1 : null;
  return average([rsiRecovery, stochRecovery, macd, heikin]);
}

function evidenceScores(
  ind15: IndicatorSnapshot,
  ind1h: IndicatorSnapshot,
  ind4h: IndicatorSnapshot,
  structure: StructureSnapshot,
  zones: LiquidityZone[],
  pattern: PatternResult,
  funding: FundingRate | undefined,
  context: MarketContext
): EvidenceFamilies {
  const sellSweep = zones.some((zone) => zone.type === "sell_side" && zone.swept && zone.reclaimed);
  const bullishStructure = structure.event === "BOS_BULLISH" || structure.event === "CHOCH_BULLISH";
  const structureScore = clamp(Math.max(
    sellSweep ? 0.95 : 0,
    bullishStructure ? 0.9 : 0,
    structure.trend === "up" ? 0.68 : structure.trend === "down" ? 0.12 : 0.4,
    pattern.status === "CONFIRMED" && !pattern.bearish ? pattern.confidence : 0
  ));

  const trendSignals: Array<number | null> = [
    ind1h.ema20 !== null && ind1h.ema50 !== null ? (ind1h.ema20 > ind1h.ema50 ? 0.75 : 0.2) : null,
    ind4h.ema20 !== null && ind4h.ema50 !== null ? (ind4h.ema20 > ind4h.ema50 ? 0.85 : 0.15) : null,
    structure.trend === "up" ? 0.8 : structure.trend === "down" ? 0.1 : 0.45,
  ];
  const trend = average(trendSignals);
  const momentum = average([momentumScore(ind1h), momentumScore(ind4h)]);
  const volumeRatio = ind15.volumeAvg20 && ind15.volumeAvg20 > 0 ? ind15.volume / ind15.volumeAvg20 : null;
  const participation = average([
    volumeRatio === null ? null : clamp((volumeRatio - 0.6) / 1.4),
    ind1h.obvDivergence === "bullish" ? 0.8 : ind1h.obvDivergence === "bearish" ? 0.15 : 0.45,
  ]);
  const meanReversion = average([
    ind1h.rsi === null ? null : ind1h.rsi < 30 ? 0.9 : ind1h.rsi < 40 ? 0.65 : ind1h.rsi > 70 ? 0.1 : 0.35,
    ind1h.bbLower === null || ind1h.bbUpper === null ? null : ind1h.close <= ind1h.bbLower * 1.01 ? 0.85 : ind1h.close >= ind1h.bbUpper ? 0.1 : 0.4,
    ind1h.vwapDist === null ? null : ind1h.vwapDist < -2 ? 0.85 : ind1h.vwapDist < 0 ? 0.6 : 0.25,
  ]);
  const derivatives = funding?.signal === "extreme_short"
    ? (sellSweep || bullishStructure ? 0.75 : 0.25)
    : funding?.signal === "extreme_long" ? 0.15 : funding ? 0.5 : 0.4;
  const marketContext = context.riskMode === "RISK_ON" ? 0.8 : context.riskMode === "RISK_OFF" ? 0.2 : 0.55;
  return { structure: structureScore, trend, momentum, participation, meanReversion, derivatives, marketContext };
}

function classifySetup(
  evidence: EvidenceFamilies,
  regime: RegimeSnapshot,
  structure: StructureSnapshot,
  zones: LiquidityZone[],
  isNewListing: boolean,
  historyReady: boolean
): SetupType {
  const sweptAndReclaimed = zones.some((zone) => zone.type === "sell_side" && zone.swept && zone.reclaimed);
  if (isNewListing && !historyReady) return "NEW_LISTING";
  if (sweptAndReclaimed && evidence.structure >= 0.65 && evidence.momentum >= 0.5) return "LIQUIDITY_SWEEP_REVERSAL";
  if ((structure.event === "BOS_BULLISH" || structure.event === "CHOCH_BULLISH") && evidence.trend >= 0.58 && evidence.participation >= 0.35) return "BREAKOUT_CONTINUATION";
  if (regime.regime === "trending" && evidence.trend >= 0.62 && evidence.structure >= 0.45 && evidence.momentum >= 0.45) return "TREND_PULLBACK";
  if ((regime.regime === "ranging" || regime.regime === "mean_reverting") && evidence.meanReversion >= 0.65 && evidence.momentum >= 0.5 && evidence.structure >= 0.35) return "MEAN_REVERSION";
  if (evidence.momentum >= 0.72 && evidence.participation >= 0.65 && evidence.trend >= 0.5) return "EARLY_MOMENTUM";
  return "NO_VALID_SETUP";
}

const WEIGHTS: Record<Exclude<SetupType, "NO_VALID_SETUP" | "NEW_LISTING">, EvidenceFamilies> = {
  TREND_PULLBACK: { structure: 0.22, trend: 0.26, momentum: 0.16, participation: 0.12, meanReversion: 0.08, derivatives: 0.04, marketContext: 0.12 },
  BREAKOUT_CONTINUATION: { structure: 0.27, trend: 0.2, momentum: 0.15, participation: 0.2, meanReversion: 0.02, derivatives: 0.04, marketContext: 0.12 },
  LIQUIDITY_SWEEP_REVERSAL: { structure: 0.32, trend: 0.08, momentum: 0.2, participation: 0.16, meanReversion: 0.1, derivatives: 0.04, marketContext: 0.1 },
  MEAN_REVERSION: { structure: 0.2, trend: 0.08, momentum: 0.2, participation: 0.12, meanReversion: 0.26, derivatives: 0.04, marketContext: 0.1 },
  EARLY_MOMENTUM: { structure: 0.14, trend: 0.18, momentum: 0.25, participation: 0.23, meanReversion: 0.02, derivatives: 0.04, marketContext: 0.14 },
};

function qualityScore(type: SetupType, evidence: EvidenceFamilies, regime: RegimeSnapshot, context: MarketContext): number {
  if (type === "NO_VALID_SETUP") return Math.min(49, Math.round(average(Object.values(evidence)) * 100));
  if (type === "NEW_LISTING") return 45;
  const weights = WEIGHTS[type];
  let score = (Object.keys(evidence) as Array<keyof EvidenceFamilies>).reduce((sum, family) => sum + evidence[family] * weights[family], 0) * 100;
  if (regime.regime === "volatile") score -= 8;
  if (regime.regime === "calm" && type === "EARLY_MOMENTUM") score -= 8;
  if (context.riskMode === "RISK_OFF") score -= 6;
  return Math.round(clamp(score, 0, 100));
}

function buildTradePlan(
  type: SetupType,
  price: number,
  atr: number,
  pivots: Pivot[],
  zones: LiquidityZone[],
  candles: Candle[]
) {
  const confirmedLows = pivots.filter((pivot) => pivot.type === "low" && pivot.price < price).sort((a, b) => b.index - a.index);
  const sweptSell = zones.filter((zone) => zone.type === "sell_side" && zone.swept && zone.reclaimed).sort((a, b) => b.lastIndex - a.lastIndex)[0];
  const structuralLow = sweptSell?.sweptIndex !== undefined ? candles[sweptSell.sweptIndex]?.low : confirmedLows[0]?.price;
  let stopLoss = structuralLow && structuralLow < price ? structuralLow - atr * 0.2 : price - atr * 1.5;
  if (stopLoss <= 0 || price - stopLoss > atr * 5) stopLoss = Math.max(price - atr * 1.5, price * 0.5);

  let entry = price;
  let entryType: EntryType = "WAIT_FOR_CONFIRMATION";
  if (type === "BREAKOUT_CONTINUATION" || type === "LIQUIDITY_SWEEP_REVERSAL") {
    entryType = "MARKET";
  } else if (type === "TREND_PULLBACK" || type === "MEAN_REVERSION") {
    const candidate = confirmedLows.find((pivot) => price - pivot.price <= atr * 1.5)?.price;
    if (candidate && candidate < price) { entry = candidate; entryType = "LIMIT"; }
  }

  const targets = [
    ...zones.filter((zone) => zone.type === "buy_side" && zone.level > entry).map((zone) => zone.level),
    ...pivots.filter((pivot) => pivot.type === "high" && pivot.price > entry).map((pivot) => pivot.price),
  ].sort((a, b) => a - b);
  const takeProfit1 = targets[0] ?? entry + atr * 2.5;
  const takeProfit2 = targets.find((target) => target > takeProfit1) ?? entry + atr * 4;
  const risk = entry - stopLoss;
  return {
    entryType,
    entryTriggered: entryType === "MARKET",
    entry,
    stopLoss,
    takeProfit1,
    takeProfit2,
    riskRewardT1: risk > 0 ? (takeProfit1 - entry) / risk : 0,
    riskRewardT2: risk > 0 ? (takeProfit2 - entry) / risk : 0,
  };
}

function priceFromMeta(meta: ScanMeta, h1: Candle[]): PriceValidation {
  if (meta.priceValidation) return meta.priceValidation;
  const live = meta.livePrice;
  const close = h1.at(-1)?.close ?? null;
  const price = typeof live === "number" && Number.isFinite(live) && live > 0 ? live : close;
  return {
    price,
    priceSource: typeof live === "number" && Number.isFinite(live) && live > 0 ? "binance_ticker" : price ? "completed_candle" : "none",
    binancePrice: typeof live === "number" && Number.isFinite(live) && live > 0 ? live : null,
    gatePrice: null,
    priceDiscrepancyPct: null,
    priceValidated: false,
    priceValidationStatus: price ? "BINANCE_ONLY" : "NO_VALID_PRICE",
  };
}

export function scanSymbol(
  symbol: string,
  candles: { m15: Candle[]; h1: Candle[]; h4: Candle[] },
  meta: ScanMeta,
  options: ScanOptions = {}
): ScanResult | null {
  const { m15, h1, h4 } = candles;
  if (m15.length < 2 || h1.length < 2 || h4.length < 2) return null;
  const validation = priceFromMeta(meta, h1);
  if (validation.price === null || validation.price <= 0 || validation.priceValidationStatus === "NO_VALID_PRICE" || validation.priceValidationStatus === "PRICE_MISMATCH") return null;
  const price = validation.price;
  const context = options.marketContext ?? NEUTRAL_CONTEXT;

  const ind15 = computeIndicators(m15);
  const ind1h = computeIndicators(h1);
  const ind4h = computeIndicators(h4);
  const regime = classifyRegime(h1, ind1h);
  const pivots1h = computeZigZag(h1, 2);
  const pivots4h = computeZigZag(h4, 2.5);
  const structure = detectStructure(h4, pivots4h, "close");
  const zones = findLiquidityZones(pivots4h, h4);
  const pattern4h = detectPattern(pivots4h, h4, { recentVolumes: h4.slice(-20).map((candle) => candle.volume), volumeAvg20: ind4h.volumeAvg20 ?? 0 });
  const pattern1h = detectPattern(pivots1h, h1, { recentVolumes: h1.slice(-20).map((candle) => candle.volume), volumeAvg20: ind1h.volumeAvg20 ?? 0 });
  const pattern = pattern4h.type !== "none" ? pattern4h : pattern1h;

  const listingAgeHours = estimateListingAgeHours(m15, h1, h4);
  const isNewListing = listingAgeHours !== null && listingAgeHours <= 48;
  const listingCandles = m15.length < KLINES_LIMIT ? m15 : h1.length < KLINES_LIMIT ? h1 : h4;
  const exit = detectExitLiquidity(isNewListing, listingCandles);
  const evidence = evidenceScores(ind15, ind1h, ind4h, structure, zones, pattern, options.funding, context);
  const historyReady = m15.length >= 50 && h1.length >= 50 && h4.length >= 50;
  let type = classifySetup(evidence, regime, structure, zones, isNewListing, historyReady);
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (exit.possibleExitLiquidity) { blockers.push("Fresh listing has already retraced sharply from its observed high"); type = "NO_VALID_SETUP"; }
  if (structure.trend === "down" && structure.event !== "CHOCH_BULLISH") blockers.push("Confirmed 4h structure is bearish");
  if (pattern.status === "CONFIRMED" && pattern.bearish) blockers.push(`Confirmed bearish pattern: ${pattern.type.replaceAll("_", " ")}`);
  if (validation.priceValidationStatus === "GATE_UNAVAILABLE" || validation.priceValidationStatus === "BINANCE_ONLY") warnings.push("Cross-exchange price validation is unavailable");
  if (context.riskMode === "RISK_OFF" && symbol !== "BTCUSDT") warnings.push("BTC context is risk-off for altcoin longs");
  if (options.funding?.signal === "extreme_short" && evidence.structure < 0.65) warnings.push("Negative funding is unconfirmed by bullish structure");

  let score = qualityScore(type, evidence, regime, context);
  if (blockers.length > 0) score = Math.min(score, 49);
  const atr = ind1h.atr && ind1h.atr > 0 ? ind1h.atr : price * 0.02;
  const plan = buildTradePlan(type, price, atr, pivots4h, zones, h4);
  if (type !== "NO_VALID_SETUP" && type !== "NEW_LISTING" && plan.riskRewardT1 < 1.5) {
    blockers.push(`Nearest realistic target offers only ${plan.riskRewardT1.toFixed(1)}R`);
    score = Math.min(score, 49);
  }

  const eligible = type !== "NO_VALID_SETUP" && type !== "NEW_LISTING" && blockers.length === 0;
  const tier: Tier = !eligible ? "NONE" : score >= 80 ? "S" : score >= 68 ? "A" : score >= 55 ? "B" : "NONE";
  const actionable = tier !== "NONE";
  const effectivePlan = actionable
    ? plan
    : { ...plan, entryType: "WAIT_FOR_CONFIRMATION" as const, entryTriggered: false };
  const degraded = validation.priceValidationStatus !== "VALIDATED";
  const status: SetupStatus = blockers.length > 0
    ? "INVALID"
    : tier === "NONE" || type === "NO_VALID_SETUP" || type === "NEW_LISTING" || effectivePlan.entryType === "WAIT_FOR_CONFIRMATION"
      ? "WATCH"
      : degraded ? "DEGRADED_DATA" : effectivePlan.entryType === "LIMIT" ? "WAITING_ENTRY" : "READY";
  const flags = (Object.keys(evidence) as Array<keyof EvidenceFamilies>).map((family) => ({
    key: family,
    label: `${family.replace(/([A-Z])/g, " $1").toLowerCase()} ${Math.round(evidence[family] * 100)}`,
    weak: evidence[family] >= 0.45 && evidence[family] < 0.7,
    strong: evidence[family] >= 0.7,
  }));
  const signalCount = flags.filter((flag) => flag.weak || flag.strong).length;
  const active = flags.filter((flag) => flag.strong).map((flag) => flag.key.replace(/([A-Z])/g, " $1").toLowerCase());
  const reason = type === "NO_VALID_SETUP"
    ? blockers[0] ?? "No setup family met its required evidence"
    : `${type.replaceAll("_", " ").toLowerCase()}, strongest evidence: ${active.join(", ") || "none"}`;
  const nearestSell = zones.filter((zone) => zone.type === "sell_side" && zone.level < price).sort((a, b) => b.level - a.level)[0] ?? null;

  return {
    symbol,
    tier,
    status,
    setup: { type, direction: actionable ? "LONG" : "NONE", qualityScore: score, evidenceFamilies: evidence, blockers, warnings },
    price,
    signalCount,
    trend4h: structure.trend,
    structureEvent: structure.event,
    flags,
    reason,
    ...effectivePlan,
    atr: ind1h.atr,
    priceChangePercent: meta.priceChangePercent,
    quoteVolume: meta.quoteVolume,
    candidateReasons: meta.candidateReasons ?? [],
    nearLiquidity: !!nearestSell,
    liquidityPrice: nearestSell?.level ?? null,
    isNewListing,
    listingAgeHours,
    ...exit,
    regime,
    marketContext: context,
    priceSource: validation.priceSource,
    priceValidationStatus: validation.priceValidationStatus,
    priceValidated: validation.priceValidated,
    binancePrice: validation.binancePrice,
    gatePrice: validation.gatePrice,
    priceDiscrepancyPct: validation.priceDiscrepancyPct,
    tickerLastPrice: validation.binancePrice,
    candlePolicy: "completed_only",
    pattern,
  };
}
