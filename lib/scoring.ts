import type { Candle } from "./binance";
import { KLINES_LIMIT } from "./binance";
import { computeIndicators, lastAtr, type IndicatorSnapshot } from "./indicators";
import { computeZigZag, detectStructure, type Pivot, type StructureSnapshot } from "./zigzag";
import { summarizeStructure, type StructureSummary } from "./structure-summary";
import type { BtcRegime } from "./analytics/btc-regime";
import { findFairValueGaps, findLiquidityZones, findOrderBlocks, type LiquidityZone } from "./smc";
import { detectPattern, type PatternResult } from "./patterns";
import type { FundingRate } from "./futures";
import { classifyRegime, type RegimeSnapshot } from "./regime";
import type { Instrument, MarketType, PriceSource, PriceValidation, PriceValidationStatus } from "./market/types";
import { volatilityProfile, type VolatilityProfile } from "./analytics/volatility";
import { relativeStrength, type RelativeStrength } from "./analytics/relative-strength";
import { buildCostModel, netRiskReward, type CostModel } from "./signals/costs";
import type { DerivativesContext } from "./signals/derivatives";

/**
 * v6.0.0: adds SHORT analysis for perpetuals (reciprocal-price mirror), VOLATILITY_EXPANSION (experimental,
 * tier capped at B), evidence detail/coverage, cost model and net R:R, plan validation, and a below-neutral
 * value for missing BTC context. LONG evidence formulas, weights and tier thresholds are unchanged from v5.0.0.
 */
export const SIGNAL_VERSION = "v6.1.1";
export type Tier = "S" | "A" | "B" | "NONE";
export type SetupType = "TREND_PULLBACK" | "BREAKOUT_CONTINUATION" | "LIQUIDITY_SWEEP_REVERSAL" | "MEAN_REVERSION" | "EARLY_MOMENTUM" | "VOLATILITY_EXPANSION" | "NEW_LISTING" | "NO_VALID_SETUP";
export type SignalDirection = "LONG" | "SHORT" | "NEUTRAL";
export type AnalysisSide = "LONG" | "SHORT";
export type LifecycleState = "CANDIDATE" | "WATCH" | "WAITING_ENTRY" | "TRIGGERED" | "INVALIDATED";
export type EvidenceStatus = "OK" | "PARTIAL" | "MISSING";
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
  /** False when BTC data was unavailable. Missing context scores below neutral. Absent = available (v5). */
  available?: boolean;
  /** Direction this context was evaluated for. RISK_ON for SHORT means BTC conditions favour shorts. */
  side?: AnalysisSide;
}

export interface EvidenceDetail {
  family: keyof EvidenceFamilies;
  /** Normalized 0..1 family value in the analysed direction. */
  score: number;
  /** Setup-specific weight (0 when the setup has no weights). */
  weight: number;
  /** score * weight * 100, before regime/context adjustments. */
  contribution: number;
  status: EvidenceStatus;
  note: string;
  /** Correlated indicators grouped into this family. */
  group: string;
}

export interface SetupQuality {
  type: SetupType;
  direction: "LONG" | "SHORT" | "NONE";
  qualityScore: number;
  evidenceFamilies: EvidenceFamilies;
  blockers: string[];
  warnings: string[];
  /** Added in v6. */
  evidenceDetail?: EvidenceDetail[];
  /** Core families with non-missing evidence / 5. */
  evidenceCoverage?: number;
  /** True for experimental setup families whose tier is capped until research validates them. */
  experimental?: boolean;
  scoreExplanation?: string;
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
  // ---- schema 2 (v6) additions ----
  signalVersion?: string;
  signalId?: string;
  /** Close time of the last completed 1h candle used for the decision (epoch ms). */
  signalTime?: number;
  marketType?: MarketType;
  instrument?: Instrument | null;
  direction?: SignalDirection;
  lifecycle?: LifecycleState;
  stopBasis?: "STRUCTURE" | "ATR_FALLBACK";
  targetBasis?: "LIQUIDITY_OR_STRUCTURE" | "ATR_FALLBACK";
  costs?: CostModel;
  netRiskRewardT1?: number;
  volatility?: VolatilityProfile;
  relativeStrength?: RelativeStrength;
  derivatives?: DerivativesContext | null;
  /** The opposite-direction analysis summary for perpetuals (no plan). */
  alternative?: { direction: AnalysisSide; setup: SetupType; qualityScore: number; tier: Tier } | null;
  /** Pinned holding (configured watchlist): deep-scanned regardless of the candidate funnel. */
  holding?: boolean;
  /** 4h structure the engine evaluated (pivots, BOS/CHoCH, liquidity sweeps/reclaims), real prices. Read-only. */
  structure?: StructureSummary;
}

interface ScanMeta {
  priceChangePercent: number;
  quoteVolume: number;
  livePrice?: number;
  candidateReasons?: string[];
  priceValidation?: PriceValidation;
}

export interface ScanOptions {
  funding?: FundingRate;
  marketContext?: MarketContext;
  /** Analysed direction. SHORT is only valid for USDT_PERPETUAL. Default LONG. */
  side?: AnalysisSide;
  marketType?: MarketType;
  instrument?: Instrument | null;
  /** BTC candles for relative strength (original orientation). */
  benchmark?: { symbol: string; m15: Candle[]; h1: Candle[]; h4: Candle[] } | null;
  derivatives?: DerivativesContext | null;
  /** Cost inputs for perpetuals. */
  takerFeeRate?: number | null;
  spreadBook?: { bid: number | null; ask: number | null };
  fundingRate?: number | null;
  fundingIntervalHours?: number | null;
  /** Reference time for listing age; defaults to Date.now(). Research passes the decision time. */
  now?: number;
  /** Research-only ablation: families whose weight is removed and remaining weights renormalized. */
  ablate?: Array<keyof EvidenceFamilies>;
  /** Signal rule set; defaults to defaultRules(marketType). Research passes explicit rules to compare versions. */
  rules?: Partial<SignalRules>;
  /** BTC daily close vs SMA100 at decision time (`lib/analytics/btc-regime.ts`); null/undefined = unavailable. */
  btcRegime?: BtcRegime | null;
}

/** Versioned signal rules. Production uses defaultRules(marketType); research compares rule sets on identical data. */
export interface SignalRules {
  /** LIQUIDITY_SWEEP_REVERSAL needs a sell-side sweep reclaimed within the last N 4h candles with price still above it. null = any time in the window (v6.0.0). */
  lsrRecencyBars: number | null;
  /** Direction gate: LONG only when BTC daily close > SMA100, SHORT only when below; unavailable regime blocks. */
  btcRegimeGate: boolean;
}
export const V600_RULES: SignalRules = { lsrRecencyBars: null, btcRegimeGate: false };
/**
 * v6.1.0 production rules, adopted per market by the pre-registered test in docs/research/SIGNAL_RULES_V61.md:
 * spot passed only H2 (BTC gate); perps passed H1, H2 and H1+H2, H1 selected on VALIDATION. Expectancy remains
 * negative on spot and not significantly different from zero on perps.
 */
export const V610_RULES: Record<MarketType, SignalRules> = {
  SPOT: { lsrRecencyBars: null, btcRegimeGate: true },
  USDT_PERPETUAL: { lsrRecencyBars: 6, btcRegimeGate: false },
};
export const defaultRules = (marketType: MarketType): SignalRules => V610_RULES[marketType];

const NEUTRAL_CONTEXT: MarketContext = {
  riskMode: "NEUTRAL",
  btcTrend1h: "range",
  btcTrend4h: "range",
  btcVolatility: "normal",
  reason: "BTC context unavailable",
  available: false,
};

/** Reciprocal-price transform: an exact mirror in log-price, so long-side logic analyses the short side. */
export function invertCandles(candles: Candle[]): Candle[] {
  return candles.map((candle) => ({
    ...candle,
    open: 1 / candle.open,
    high: 1 / candle.low,
    low: 1 / candle.high,
    close: 1 / candle.close,
  }));
}

function invertPrice(value: number | null): number | null {
  return value !== null && value > 0 ? 1 / value : null;
}

function invertFunding(funding: FundingRate | undefined): FundingRate | undefined {
  if (!funding) return undefined;
  const signal: FundingRate["signal"] = funding.signal === "extreme_short" ? "extreme_long" : funding.signal === "extreme_long" ? "extreme_short" : funding.signal;
  return { ...funding, fundingRate: -funding.fundingRate, signal };
}

const MIRROR_PATTERN: Record<PatternResult["type"], PatternResult["type"]> = {
  double_bottom: "double_top",
  double_top: "double_bottom",
  head_and_shoulders: "inverse_head_and_shoulders",
  inverse_head_and_shoulders: "head_and_shoulders",
  ascending_wedge: "descending_wedge",
  descending_wedge: "ascending_wedge",
  triangle_compression: "triangle_compression",
  none: "none",
};
const MIRROR_WORDS: Array<[string, string]> = [["Double bottom", "Double top"], ["Inverse H&S", "H&S"], ["ascending wedge", "descending wedge"]];
/** Patterns of a SHORT are detected on reciprocal prices: name what the real chart shows. */
export function mirrorPatternText(text: string): string {
  for (const [a, b] of MIRROR_WORDS) {
    if (text.startsWith(a)) return b + text.slice(a.length);
    if (text.startsWith(b)) return a + text.slice(b.length);
  }
  return text;
}
const BEARISH_PATTERNS = new Set<PatternResult["type"]>(["double_top", "head_and_shoulders", "ascending_wedge"]);

function mirrorEvent(event: string): string {
  return event.includes("BULLISH") ? event.replace("BULLISH", "BEARISH") : event.replace("BEARISH", "BULLISH");
}

function mirrorTrend(trend: "up" | "down" | "range"): "up" | "down" | "range" {
  return trend === "up" ? "down" : trend === "down" ? "up" : "range";
}

function clamp(value: number, min = 0, max = 1): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function average(values: Array<number | null>): number {
  const finite = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return finite.length === 0 ? 0 : finite.reduce((sum, value) => sum + value, 0) / finite.length;
}

function estimateListingAgeHours(m15: Candle[], h1: Candle[], h4: Candle[], now = Date.now()): number | null {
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

/**
 * BTC context for a given side. For SHORT the BTC candles are mirrored so RISK_ON means conditions favour shorts.
 */
export function computeMarketContext(candles: { h1: Candle[]; h4: Candle[] }, side: AnalysisSide = "LONG"): MarketContext {
  if (candles.h1.length < 20 || candles.h4.length < 20) return { ...NEUTRAL_CONTEXT, side };
  if (side === "SHORT") {
    const mirrored = computeMarketContext({ h1: invertCandles(candles.h1), h4: invertCandles(candles.h4) }, "LONG");
    const trend1h = mirrorTrend(mirrored.btcTrend1h);
    const trend4h = mirrorTrend(mirrored.btcTrend4h);
    return { ...mirrored, btcTrend1h: trend1h, btcTrend4h: trend4h, side: "SHORT", reason: `BTC 1h ${trend1h}, 4h ${trend4h}, ${mirrored.btcVolatility} volatility (evaluated for shorts)` };
  }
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
    available: true,
    side: "LONG",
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
  const marketContext = context.available === false ? 0.4 : context.riskMode === "RISK_ON" ? 0.8 : context.riskMode === "RISK_OFF" ? 0.2 : 0.55;
  return { structure: structureScore, trend, momentum, participation, meanReversion, derivatives, marketContext };
}

function evidenceStatus(
  ind15: IndicatorSnapshot,
  ind1h: IndicatorSnapshot,
  ind4h: IndicatorSnapshot,
  funding: FundingRate | undefined,
  context: MarketContext
): Record<keyof EvidenceFamilies, { status: EvidenceStatus; note: string; group: string }> {
  const momentumInputs = [ind1h.rsi, ind1h.stochRsiK, ind1h.macdHist, ind4h.rsi, ind4h.stochRsiK, ind4h.macdHist];
  const momentumDefined = momentumInputs.filter((value) => value !== null).length;
  const trendDefined = [ind1h.ema20, ind1h.ema50, ind4h.ema20, ind4h.ema50].filter((value) => value !== null).length;
  const meanDefined = [ind1h.rsi, ind1h.bbLower, ind1h.vwapDist].filter((value) => value !== null).length;
  const volumeDefined = ind15.volumeAvg20 !== null && ind15.volumeAvg20 > 0;
  const status = (defined: number, total: number): EvidenceStatus => defined === 0 ? "MISSING" : defined < total ? "PARTIAL" : "OK";
  return {
    structure: { status: "OK", note: "Confirmed 4h pivots, BOS/CHoCH, sweeps/reclaims, confirmed patterns", group: "structure" },
    trend: { status: status(trendDefined, 4), note: trendDefined < 4 ? "Some EMA inputs lack warmup history; missing inputs are excluded, not defaulted" : "1h/4h EMA20 vs EMA50 and 4h structure trend", group: "EMA alignment" },
    momentum: { status: status(momentumDefined, 6), note: "RSI, Stoch RSI, MACD histogram and Heikin-Ashi grouped as one correlated family", group: "oscillators" },
    participation: { status: volumeDefined ? "OK" : "PARTIAL", note: volumeDefined ? "15m relative volume and 1h OBV divergence" : "Relative volume unavailable; OBV-only", group: "volume" },
    meanReversion: { status: status(meanDefined, 3), note: "1h RSI extremes, Bollinger position, rolling VWAP distance", group: "stretch" },
    derivatives: funding
      ? { status: "OK", note: "Funding rate context only; cannot create a setup", group: "derivatives" }
      : { status: "MISSING", note: "Funding unavailable; family scored 0.40 (below neutral)", group: "derivatives" },
    marketContext: context.available === false
      ? { status: "MISSING", note: "BTC context unavailable; family scored 0.40 (below neutral)", group: "market" }
      : { status: "OK", note: context.reason, group: "market" },
  };
}

function classifySetup(
  evidence: EvidenceFamilies,
  regime: RegimeSnapshot,
  structure: StructureSnapshot,
  zones: LiquidityZone[],
  isNewListing: boolean,
  historyReady: boolean,
  volatility?: VolatilityProfile
): SetupType {
  const sweptAndReclaimed = zones.some((zone) => zone.type === "sell_side" && zone.swept && zone.reclaimed);
  if (isNewListing && !historyReady) return "NEW_LISTING";
  if (sweptAndReclaimed && evidence.structure >= 0.65 && evidence.momentum >= 0.5) return "LIQUIDITY_SWEEP_REVERSAL";
  if ((structure.event === "BOS_BULLISH" || structure.event === "CHOCH_BULLISH") && evidence.trend >= 0.58 && evidence.participation >= 0.35) return "BREAKOUT_CONTINUATION";
  if (regime.regime === "trending" && evidence.trend >= 0.62 && evidence.structure >= 0.45 && evidence.momentum >= 0.45) return "TREND_PULLBACK";
  if ((regime.regime === "ranging" || regime.regime === "mean_reverting") && evidence.meanReversion >= 0.65 && evidence.momentum >= 0.5 && evidence.structure >= 0.35) return "MEAN_REVERSION";
  if (evidence.momentum >= 0.72 && evidence.participation >= 0.65 && evidence.trend >= 0.5) return "EARLY_MOMENTUM";
  if (volatility?.compressed && volatility.bullishExpansion && evidence.participation >= 0.5 && evidence.trend >= 0.45) return "VOLATILITY_EXPANSION";
  return "NO_VALID_SETUP";
}

const WEIGHTS: Record<Exclude<SetupType, "NO_VALID_SETUP" | "NEW_LISTING">, EvidenceFamilies> = {
  TREND_PULLBACK: { structure: 0.22, trend: 0.26, momentum: 0.16, participation: 0.12, meanReversion: 0.08, derivatives: 0.04, marketContext: 0.12 },
  BREAKOUT_CONTINUATION: { structure: 0.27, trend: 0.2, momentum: 0.15, participation: 0.2, meanReversion: 0.02, derivatives: 0.04, marketContext: 0.12 },
  LIQUIDITY_SWEEP_REVERSAL: { structure: 0.32, trend: 0.08, momentum: 0.2, participation: 0.16, meanReversion: 0.1, derivatives: 0.04, marketContext: 0.1 },
  MEAN_REVERSION: { structure: 0.2, trend: 0.08, momentum: 0.2, participation: 0.12, meanReversion: 0.26, derivatives: 0.04, marketContext: 0.1 },
  EARLY_MOMENTUM: { structure: 0.14, trend: 0.18, momentum: 0.25, participation: 0.23, meanReversion: 0.02, derivatives: 0.04, marketContext: 0.14 },
  // Experimental (v6): unvalidated weights mirror BREAKOUT_CONTINUATION; tier is capped at B.
  VOLATILITY_EXPANSION: { structure: 0.27, trend: 0.2, momentum: 0.15, participation: 0.2, meanReversion: 0.02, derivatives: 0.04, marketContext: 0.12 },
};
const EXPERIMENTAL_SETUPS = new Set<SetupType>(["VOLATILITY_EXPANSION"]);

function effectiveWeights(type: SetupType, ablate: Array<keyof EvidenceFamilies> = []): EvidenceFamilies | null {
  if (type === "NO_VALID_SETUP" || type === "NEW_LISTING") return null;
  const weights = { ...WEIGHTS[type] };
  if (ablate.length === 0) return weights;
  for (const family of ablate) weights[family] = 0;
  const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
  if (total <= 0) return weights;
  for (const family of Object.keys(weights) as Array<keyof EvidenceFamilies>) weights[family] /= total;
  return weights;
}

function qualityScore(type: SetupType, evidence: EvidenceFamilies, regime: RegimeSnapshot, context: MarketContext, ablate: Array<keyof EvidenceFamilies> = []): number {
  if (type === "NO_VALID_SETUP") return Math.min(49, Math.round(average(Object.values(evidence)) * 100));
  if (type === "NEW_LISTING") return 45;
  const weights = effectiveWeights(type, ablate)!;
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
  let stopBasis: "STRUCTURE" | "ATR_FALLBACK" = structuralLow && structuralLow < price ? "STRUCTURE" : "ATR_FALLBACK";
  let stopLoss = structuralLow && structuralLow < price ? structuralLow - atr * 0.2 : price - atr * 1.5;
  if (stopLoss <= 0 || price - stopLoss > atr * 5) { stopLoss = Math.max(price - atr * 1.5, price * 0.5); stopBasis = "ATR_FALLBACK"; }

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
    stopBasis,
    targetBasis: targets[0] !== undefined ? "LIQUIDITY_OR_STRUCTURE" as const : "ATR_FALLBACK" as const,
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

function stableId(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function validPlanLevels(side: AnalysisSide, entry: number, stop: number, target: number): boolean {
  if (![entry, stop, target].every((value) => Number.isFinite(value) && value > 0)) return false;
  return side === "LONG" ? stop < entry && target > entry : stop > entry && target < entry;
}

/**
 * Analyse one instrument in one direction from completed candles.
 *
 * SHORT analysis runs the unchanged long-side logic on reciprocal-price candles (1/p), which mirrors
 * structure, pivots, sweeps and EMA ordering exactly in log-price. Plans are mapped back to real prices and
 * reward/risk is recomputed in real prices before the 1.5R gate. Oscillators computed on price differences
 * (RSI, MACD) are approximately, not exactly, mirrored. Spot SHORT is rejected.
 */
export function scanSymbol(
  symbol: string,
  candles: { m15: Candle[]; h1: Candle[]; h4: Candle[] },
  meta: ScanMeta,
  options: ScanOptions = {}
): ScanResult | null {
  const side: AnalysisSide = options.side ?? "LONG";
  const marketType: MarketType = options.marketType ?? "SPOT";
  if (side === "SHORT" && marketType === "SPOT") throw new Error("Spot SHORT plans are not supported");
  const original = candles;
  if (original.m15.length < 2 || original.h1.length < 2 || original.h4.length < 2) return null;
  const validation = priceFromMeta(meta, original.h1);
  if (validation.price === null || validation.price <= 0 || validation.priceValidationStatus === "NO_VALID_PRICE" || validation.priceValidationStatus === "PRICE_MISMATCH") return null;
  const realPrice = validation.price;
  const short = side === "SHORT";
  const view = short
    ? { m15: invertCandles(original.m15), h1: invertCandles(original.h1), h4: invertCandles(original.h4) }
    : original;
  const { m15, h1, h4 } = view;
  const price = short ? 1 / realPrice : realPrice;
  const funding = short ? invertFunding(options.funding) : options.funding;
  const context = options.marketContext ?? { ...NEUTRAL_CONTEXT, side };

  const ind15 = computeIndicators(m15);
  const ind1h = computeIndicators(h1);
  const ind4h = computeIndicators(h4);
  const regime = classifyRegime(h1, ind1h);
  const pivots1h = computeZigZag(h1, 2);
  const pivots4h = computeZigZag(h4, 2.5);
  const structure = detectStructure(h4, pivots4h, "close");
  const zones = findLiquidityZones(pivots4h, h4);
  const rules: SignalRules = { ...defaultRules(marketType), ...options.rules };
  // Rule lsrRecencyBars: an old sweep is history, not a reversal now. Only scoring sees the filtered zones.
  const scoringZones = rules.lsrRecencyBars === null ? zones : zones.map((zone) => {
    if (zone.type !== "sell_side" || !zone.swept || !zone.reclaimed) return zone;
    const fresh = (zone.reclaimedIndex ?? -1) >= h4.length - rules.lsrRecencyBars! && price > zone.level;
    return fresh ? zone : { ...zone, swept: false, reclaimed: false, sweptIndex: undefined, reclaimedIndex: undefined };
  });
  const pattern4h = detectPattern(pivots4h, h4, { recentVolumes: h4.slice(-20).map((candle) => candle.volume), volumeAvg20: ind4h.volumeAvg20 ?? 0 });
  const pattern1h = detectPattern(pivots1h, h1, { recentVolumes: h1.slice(-20).map((candle) => candle.volume), volumeAvg20: ind1h.volumeAvg20 ?? 0 });
  const pattern = pattern4h.type !== "none" ? pattern4h : pattern1h;
  const volatility = volatilityProfile(m15, h1, meta.quoteVolume, options.spreadBook);

  const listingAgeHours = estimateListingAgeHours(original.m15, original.h1, original.h4, options.now);
  const isNewListing = listingAgeHours !== null && listingAgeHours <= 48;
  const listingCandles = original.m15.length < KLINES_LIMIT ? original.m15 : original.h1.length < KLINES_LIMIT ? original.h1 : original.h4;
  const exit = detectExitLiquidity(isNewListing, listingCandles);
  const evidence = evidenceScores(ind15, ind1h, ind4h, structure, scoringZones, pattern, funding, context);
  const statuses = evidenceStatus(ind15, ind1h, ind4h, funding, context);
  const historyReady = m15.length >= 50 && h1.length >= 50 && h4.length >= 50;
  let type = classifySetup(evidence, regime, structure, scoringZones, isNewListing, historyReady, volatility);
  const blockers: string[] = [];
  const warnings: string[] = [];
  const against = short ? "bullish" : "bearish";
  const sideLabel = short ? "shorts" : "longs";
  if (!short && exit.possibleExitLiquidity) { blockers.push("Fresh listing has already retraced sharply from its observed high"); type = "NO_VALID_SETUP"; }
  if (structure.trend === "down" && structure.event !== "CHOCH_BULLISH") blockers.push(`Confirmed 4h structure is ${against}`);
  if (pattern.status === "CONFIRMED" && pattern.bearish) blockers.push(`Confirmed ${against} pattern: ${(short ? MIRROR_PATTERN[pattern.type] : pattern.type).replaceAll("_", " ")}`);
  const coreFamilies: Array<keyof EvidenceFamilies> = ["structure", "trend", "momentum", "participation", "meanReversion"];
  const coreMissing = coreFamilies.filter((family) => statuses[family].status === "MISSING");
  if (coreMissing.length >= 2) blockers.push(`Insufficient evidence coverage: ${coreMissing.join(", ")} missing`);
  if (rules.btcRegimeGate) {
    const btcRegime = options.btcRegime ?? null;
    if (!btcRegime) blockers.push("BTC daily regime unavailable: direction gate cannot confirm");
    else if (!short && !btcRegime.aboveSma100) blockers.push("BTC daily close is below its 100-day average: longs blocked");
    else if (short && btcRegime.aboveSma100) blockers.push("BTC daily close is above its 100-day average: shorts blocked");
  }
  if (marketType === "SPOT" && (validation.priceValidationStatus === "GATE_UNAVAILABLE" || validation.priceValidationStatus === "BINANCE_ONLY" || validation.priceValidationStatus === "GATE_ONLY")) warnings.push("Cross-exchange price validation is unavailable");
  if (context.riskMode === "RISK_OFF" && symbol !== "BTCUSDT") warnings.push(`BTC context is risk-off for altcoin ${sideLabel}`);
  if (context.available === false) warnings.push("BTC market context unavailable; context family scored below neutral");
  if (funding?.signal === "extreme_short" && evidence.structure < 0.65) warnings.push(`${short ? "Positive" : "Negative"} funding is unconfirmed by ${short ? "bearish" : "bullish"} structure`);
  if (volatility.wickAnomaly) warnings.push("Last 1h candle has an abnormal wick (>3x ATR)");
  if (volatility.abnormalVolume) warnings.push("Abnormal 15m volume spike (>=5x baseline)");
  if (volatility.liquidityTier === "THIN") warnings.push("24h quote volume below $1M: executable liquidity is likely poor");

  let score = qualityScore(type, evidence, regime, context, options.ablate);
  if (blockers.length > 0) score = Math.min(score, 49);
  const atr = ind1h.atr && ind1h.atr > 0 ? ind1h.atr : price * 0.02;
  const viewPlan = buildTradePlan(type, price, atr, pivots4h, scoringZones, h4);
  const mapBack = (value: number) => (short ? 1 / value : value);
  const entry = mapBack(viewPlan.entry);
  const stopLoss = mapBack(viewPlan.stopLoss);
  const takeProfit1 = mapBack(viewPlan.takeProfit1);
  const takeProfit2 = mapBack(viewPlan.takeProfit2);
  const risk = Math.abs(entry - stopLoss);
  const riskRewardT1 = risk > 0 ? Math.abs(takeProfit1 - entry) / risk : 0;
  const riskRewardT2 = risk > 0 ? Math.abs(takeProfit2 - entry) / risk : 0;
  const plan = { ...viewPlan, entry, stopLoss, takeProfit1, takeProfit2, riskRewardT1, riskRewardT2 };
  const hasPlan = type !== "NO_VALID_SETUP" && type !== "NEW_LISTING";
  if (hasPlan && !validPlanLevels(side, entry, stopLoss, takeProfit1)) {
    blockers.push("Trade plan failed validation (non-finite level or stop/target on the wrong side)");
    score = Math.min(score, 49);
  }
  if (hasPlan && plan.riskRewardT1 < 1.5) {
    blockers.push(`Nearest realistic target offers only ${plan.riskRewardT1.toFixed(1)}R`);
    score = Math.min(score, 49);
  }
  if (plan.stopBasis === "ATR_FALLBACK" && hasPlan) warnings.push("Stop uses ATR fallback: no valid structural invalidation found");
  if (plan.targetBasis === "ATR_FALLBACK" && hasPlan) warnings.push("Target uses ATR fallback: no opposing liquidity or structure found");

  const costs = buildCostModel({
    marketType,
    side,
    takerFeeRate: options.takerFeeRate,
    spreadPct: volatility.spreadPct,
    fundingRate: options.fundingRate,
    fundingIntervalHours: options.fundingIntervalHours,
  });
  const netRiskRewardT1 = netRiskReward(entry, stopLoss, takeProfit1, costs);
  if (hasPlan && netRiskRewardT1 < 1) warnings.push(`After modeled costs the first target offers ${netRiskRewardT1.toFixed(2)}R`);

  const experimental = EXPERIMENTAL_SETUPS.has(type);
  const eligible = hasPlan && blockers.length === 0;
  let tier: Tier = !eligible ? "NONE" : score >= 80 ? "S" : score >= 68 ? "A" : score >= 55 ? "B" : "NONE";
  if (experimental && (tier === "S" || tier === "A")) { tier = "B"; warnings.push("Experimental setup family: tier capped at B until research validates it"); }
  const actionable = tier !== "NONE";
  const effectivePlan = actionable
    ? plan
    : { ...plan, entryType: "WAIT_FOR_CONFIRMATION" as const, entryTriggered: false };
  const degraded = validation.priceValidationStatus !== "VALIDATED";
  const status: SetupStatus = blockers.length > 0
    ? "INVALID"
    : tier === "NONE" || effectivePlan.entryType === "WAIT_FOR_CONFIRMATION"
      ? "WATCH"
      : degraded ? "DEGRADED_DATA" : effectivePlan.entryType === "LIMIT" ? "WAITING_ENTRY" : "READY";
  const lifecycle: LifecycleState = status === "INVALID"
    ? "INVALIDATED"
    : status === "READY" ? "TRIGGERED"
      : status === "WAITING_ENTRY" || status === "DEGRADED_DATA" ? (effectivePlan.entryTriggered ? "TRIGGERED" : "WAITING_ENTRY")
        : hasPlan ? "WATCH" : "CANDIDATE";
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
    : `${short ? "short " : ""}${type.replaceAll("_", " ").toLowerCase()}, strongest evidence: ${active.join(", ") || "none"}`;
  const nearestOpposing = zones.filter((zone) => zone.type === "sell_side" && zone.level < price).sort((a, b) => b.level - a.level)[0] ?? null;

  const weights = effectiveWeights(type, options.ablate);
  const evidenceDetail: EvidenceDetail[] = (Object.keys(evidence) as Array<keyof EvidenceFamilies>).map((family) => ({
    family,
    score: evidence[family],
    weight: weights?.[family] ?? 0,
    contribution: (weights?.[family] ?? 0) * evidence[family] * 100,
    status: statuses[family].status,
    note: statuses[family].note,
    group: statuses[family].group,
  }));
  const evidenceCoverage = coreFamilies.filter((family) => statuses[family].status !== "MISSING").length / coreFamilies.length;
  const adjustments: string[] = [];
  if (hasPlan && regime.regime === "volatile") adjustments.push("-8 volatile regime");
  if (hasPlan && regime.regime === "calm" && type === "EARLY_MOMENTUM") adjustments.push("-8 calm regime for momentum");
  if (hasPlan && context.riskMode === "RISK_OFF") adjustments.push("-6 risk-off BTC context");
  if (blockers.length > 0) adjustments.push("capped at 49 by blockers");
  const scoreExplanation = weights
    ? `Weighted evidence ${evidenceDetail.reduce((sum, item) => sum + item.contribution, 0).toFixed(1)}${adjustments.length ? `; ${adjustments.join("; ")}` : ""}. Heuristic ranking score, not a probability.`
    : `No setup family qualified; score is the capped mean evidence (max 49). Heuristic, not a probability.`;

  const signalTime = original.h1.at(-1)!.closeTime;
  const exchange = options.instrument?.exchange ?? "BINANCE";
  const direction: SignalDirection = actionable ? side : "NEUTRAL";

  return {
    symbol,
    tier,
    status,
    setup: {
      type,
      direction: actionable ? side : "NONE",
      qualityScore: score,
      evidenceFamilies: evidence,
      blockers,
      warnings,
      evidenceDetail,
      evidenceCoverage,
      experimental,
      scoreExplanation,
    },
    price: realPrice,
    signalCount,
    trend4h: short ? mirrorTrend(structure.trend) : structure.trend,
    structureEvent: short ? mirrorEvent(structure.event) : structure.event,
    flags,
    reason,
    ...effectivePlan,
    atr: short ? lastAtr(original.h1) : ind1h.atr,
    priceChangePercent: meta.priceChangePercent,
    quoteVolume: meta.quoteVolume,
    candidateReasons: meta.candidateReasons ?? [],
    nearLiquidity: !!nearestOpposing,
    liquidityPrice: nearestOpposing ? mapBack(nearestOpposing.level) : null,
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
    pattern: short ? { ...pattern, type: MIRROR_PATTERN[pattern.type], description: mirrorPatternText(pattern.description), bearish: BEARISH_PATTERNS.has(MIRROR_PATTERN[pattern.type]) } : pattern,
    signalVersion: SIGNAL_VERSION,
    signalId: stableId(`${SIGNAL_VERSION}|${exchange}:${marketType}:${symbol}|${side}|${type}|${signalTime}`),
    signalTime,
    marketType,
    instrument: options.instrument ?? null,
    direction,
    lifecycle,
    stopBasis: plan.stopBasis,
    targetBasis: plan.targetBasis,
    costs,
    netRiskRewardT1,
    volatility: short ? volatilityProfile(original.m15, original.h1, meta.quoteVolume, options.spreadBook) : volatility,
    relativeStrength: relativeStrength(original, options.benchmark ?? null),
    derivatives: options.derivatives ?? null,
    alternative: null,
    structure: summarizeStructure({ candles: h4, pivots: pivots4h, structure, zones, deviationPct: 2.5, short, realPrice }),
  };
}

const TIER_RANK: Record<Tier, number> = { S: 0, A: 1, B: 2, NONE: 3 };

/**
 * Perpetuals: analyse both directions and keep the actionable one. If both directions are actionable the
 * evidence conflicts, so the instrument is reported as WATCH with a blocker instead of picking a side.
 */
export function scanPerpetual(
  symbol: string,
  candles: { m15: Candle[]; h1: Candle[]; h4: Candle[] },
  meta: ScanMeta,
  options: Omit<ScanOptions, "side" | "marketContext" | "marketType"> & { contexts: { LONG?: MarketContext; SHORT?: MarketContext } }
): ScanResult | null {
  const { contexts, ...rest } = options;
  const long = scanSymbol(symbol, candles, meta, { ...rest, side: "LONG", marketType: "USDT_PERPETUAL", marketContext: contexts.LONG });
  const short = scanSymbol(symbol, candles, meta, { ...rest, side: "SHORT", marketType: "USDT_PERPETUAL", marketContext: contexts.SHORT });
  if (!long || !short) return long ?? short;
  const summary = (result: ScanResult) => ({ direction: (result.setup.direction === "NONE" ? (result === long ? "LONG" : "SHORT") : result.setup.direction) as AnalysisSide, setup: result.setup.type, qualityScore: result.setup.qualityScore, tier: result.tier });
  if (long.tier !== "NONE" && short.tier !== "NONE") {
    const conflict = "Long and short analyses are both actionable: conflicting evidence, no direction issued";
    const pick = long.setup.qualityScore >= short.setup.qualityScore ? long : short;
    return {
      ...pick,
      tier: "NONE",
      status: "WATCH",
      direction: "NEUTRAL",
      lifecycle: "WATCH",
      entryType: "WAIT_FOR_CONFIRMATION",
      entryTriggered: false,
      setup: { ...pick.setup, direction: "NONE", warnings: [...pick.setup.warnings, conflict] },
      alternative: summary(pick === long ? short : long),
    };
  }
  const better = TIER_RANK[long.tier] < TIER_RANK[short.tier]
    ? long
    : TIER_RANK[short.tier] < TIER_RANK[long.tier] ? short
      : long.setup.qualityScore >= short.setup.qualityScore ? long : short;
  return { ...better, alternative: summary(better === long ? short : long) };
}
