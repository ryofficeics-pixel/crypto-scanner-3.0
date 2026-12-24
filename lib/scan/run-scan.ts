import { getMarketOverview, getMultiTimeframeKlines, getSpotInstruments, KLINES_LIMIT } from "../market/binance";
import { MAX_DEEP_SCAN, MIN_DEEP_SCAN, rankCandidates } from "../market/candidates";
import { fetchGateTickers, validatePrice } from "../market/gate";
import { errorCategory, errorMessage, MarketDataError, newTelemetry, telemetryStore, type Fetcher, type RequestTelemetry } from "../market/http";
import { gateUsdtProvider, loadFuturesUniverse, type FuturesProviderPreference } from "../market/futures";
import { getGateSpotMultiTimeframe, getGateSpotSnapshot } from "../market/gate-spot";
import { loadTokenizedStocks, TOKENIZED_SNAPSHOT } from "../market/tokenized";
import { HOLDING_REASON, parseHoldings } from "./holdings";
import type { FuturesProvider, FuturesTicker } from "../market/futures/types";
import type { Candle, ErrorCategory, Instrument, MarketOverview, MarketTicker, MarketType, PriceValidation, ScanCandidate, SourceHealth, SourceStatus } from "../market/types";
import { computeMarketContext, scanPerpetual, scanSymbol, SIGNAL_VERSION, type MarketContext, type ScanResult } from "../scoring";
import type { FundingRate } from "../futures";
import { getNewListingAnnouncementsWithHealth, type ListingAnnouncement } from "../announcements";
import { computeBreadth, type BreadthSnapshot } from "../analytics/breadth";
import { getBtcRegime, type BtcRegime } from "../analytics/btc-regime";
import { buildDerivativesContext, validateFuturesPrice } from "../signals/derivatives";
import { mapWithConcurrency } from "./concurrency";

export const SCHEMA_VERSION = 2;
export type ScanMarket = "spot" | "futures" | "combined";

export interface ScanParams {
  market: ScanMarket;
  /** Deep-scan depth per market (20..100). */
  limit: number;
  futuresProvider: FuturesProviderPreference;
}

export interface FailureDetail {
  symbol: string;
  marketType: MarketType;
  category: ErrorCategory;
  message: string;
}

export interface ScanResponseBody {
  schemaVersion: number;
  signalVersion: string;
  market: ScanMarket;
  scannedAt: string;
  durationMs: number;
  candidateUniverseCount: number;
  futuresUniverseCount: number;
  deepScanCount: number;
  successfulScanCount: number;
  failedScanCount: number;
  sourceHealth: SourceHealth;
  futuresProvider: string | null;
  announcements: ListingAnnouncement[];
  breadth: BreadthSnapshot | null;
  /** BTC daily close vs SMA100 used by the spot gate (v6.1.0); null when not requested or unavailable. */
  btcRegime?: BtcRegime | null;
  marketContext: { btc: MarketContext | null; eth: MarketContext | null };
  symbolCount: number;
  candidateCount: number;
  failures: string[];
  failureDetails: FailureDetail[];
  funnel: { spot: FunnelStats | null; futures: FunnelStats | null };
  requestStats: { total: number; retries: number; bySource: Record<string, number>; budget: number };
  results: ScanResult[];
}

export interface FunnelStats {
  eligible: number;
  selected: number;
  excludedByStatus: number;
  scanned: number;
  failed: number;
  excludedExamples: Array<{ symbol: string; reason: string }>;
}

const CONCURRENCY = 6;
/** Default deep-scan depth per market. Combined scans both markets, so each gets less. */
export const DEFAULT_SCAN_LIMIT = 60;
export const DEFAULT_COMBINED_LIMIT = 40;
/** Gate public futures endpoints allow ~200 requests / 10 s; 3 kline calls per contract keeps Gate perps at or below this. */
export const GATE_PERP_MAX_DEEP_SCAN = 60;
/** Request budget scales with depth: ~5 calls per deep-scanned instrument plus fixed overhead. */
export const scanBudget = (params: Pick<ScanParams, "market" | "limit">) => 150 + 6 * params.limit * (params.market === "combined" ? 2 : 1);
const TIER_ORDER = { S: 0, A: 1, B: 2, NONE: 3 } as const;

/** `/api/holdings`: both markets, holdings only. Provider preference follows env FUTURES_PROVIDER like `/api/scan`. */
export function holdingsScanParams(): ScanParams {
  const provider = (process.env.FUTURES_PROVIDER ?? "auto").toLowerCase();
  return { market: "combined", limit: MIN_DEEP_SCAN, futuresProvider: provider === "binance" || provider === "gate" ? provider : "auto" };
}

export function parseScanParams(url: URL): { ok: true; params: ScanParams } | { ok: false; error: string } {
  const rawMarket = (url.searchParams.get("market") ?? "spot").toLowerCase();
  if (rawMarket !== "spot" && rawMarket !== "futures" && rawMarket !== "combined") return { ok: false, error: "market must be spot, futures or combined" };
  const rawLimit = url.searchParams.get("limit");
  const limitNumber = rawLimit === null ? (rawMarket === "combined" ? DEFAULT_COMBINED_LIMIT : DEFAULT_SCAN_LIMIT) : Number(rawLimit);
  if (!Number.isFinite(limitNumber)) return { ok: false, error: "limit must be a number" };
  const provider = (url.searchParams.get("futuresProvider") ?? process.env.FUTURES_PROVIDER ?? "auto").toLowerCase();
  if (provider !== "auto" && provider !== "binance" && provider !== "gate") return { ok: false, error: "futuresProvider must be auto, binance or gate" };
  return { ok: true, params: { market: rawMarket, limit: Math.min(MAX_DEEP_SCAN, Math.max(MIN_DEEP_SCAN, Math.trunc(limitNumber))), futuresProvider: provider } };
}

/** Convert a perpetual ticker into the candidate-funnel shape. 1h change is not in the universe payload. */
function futuresAsTicker(ticker: FuturesTicker): MarketTicker {
  return { symbol: ticker.instrument.symbol, lastPrice: ticker.lastPrice, priceChangePercent: ticker.priceChangePercent24h, quoteVolume: ticker.quoteVolume24h, shortTermChangePercent: null };
}

/** Normalize a perpetual funding rate (fraction per interval) to the v5 percent-per-8h FundingRate shape. */
export function toFundingSignal(symbol: string, rate: number | null, intervalHours: number | null): FundingRate | undefined {
  if (rate === null || !intervalHours) return undefined;
  const pct8h = rate * 100 * 8 / intervalHours;
  const signal: FundingRate["signal"] = pct8h < -0.1 ? "extreme_short" : pct8h > 0.1 ? "extreme_long" : Math.abs(pct8h) > 0.05 ? "moderate" : "neutral";
  return { symbol, fundingRate: pct8h, signal };
}

function unknownSpotInstrument(symbol: string): Instrument {
  return {
    exchange: "BINANCE", marketType: "SPOT", symbol, nativeSymbol: symbol, baseAsset: symbol.replace(/USDT$/, ""), quoteAsset: "USDT",
    settleAsset: null, status: "UNKNOWN", contractType: null, tickSize: null, stepSize: null, minQty: null, minNotional: null,
    contractSize: null, listingTime: null, deliveryTime: null,
  };
}

function failure(symbol: string, marketType: MarketType, error: unknown): FailureDetail {
  return { symbol, marketType, category: error instanceof MarketDataError ? error.category : "validation", message: errorMessage(error) };
}

interface ScanDeps {
  fetcher?: Fetcher;
  providers?: { binance: FuturesProvider; gate: FuturesProvider };
  now?: () => number;
  budget?: number;
  /** Pinned holdings; defaults to env HOLDINGS or DEFAULT_HOLDINGS. */
  holdings?: string[];
  /**
   * Skip candidate selection and deep-scan only pinned holdings (`/api/holdings`). Same engine, same per-symbol
   * inputs (completed candles, BTC context, validation); breadth is computed after analysis and never feeds it.
   */
  holdingsOnly?: boolean;
}

export async function runScan(params: ScanParams, deps: ScanDeps = {}): Promise<{ status: number; body: ScanResponseBody | Record<string, unknown> }> {
  const telemetry: RequestTelemetry = newTelemetry(deps.budget ?? scanBudget(params));
  return telemetryStore.run(telemetry, () => scanInner(params, deps, telemetry));
}

async function scanInner(params: ScanParams, deps: ScanDeps, telemetry: RequestTelemetry): Promise<{ status: number; body: ScanResponseBody | Record<string, unknown> }> {
  const fetcher = deps.fetcher ?? fetch;
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const wantSpot = params.market !== "futures";
  const wantFutures = params.market !== "spot";
  const notConfigured: SourceStatus = { state: "not_configured", detail: "not requested in this market mode" };

  // Stage 1: broad market data. Spot overview is critical for spot; futures universe is critical for futures.
  const [overviewResult, futuresSelection, announcements, tokenized] = await Promise.all([
    getMarketOverview(fetcher, { rolling1h: wantSpot && !deps.holdingsOnly, now: startedAt }).then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error })),
    loadFuturesUniverse(params.futuresProvider, fetcher, deps.providers),
    wantSpot ? getNewListingAnnouncementsWithHealth(fetcher) : Promise.resolve({ announcements: [], health: notConfigured as SourceStatus & { state: "ok" } }),
    wantSpot && !deps.holdingsOnly ? loadTokenizedStocks(fetcher) : Promise.resolve({ symbols: TOKENIZED_SNAPSHOT, health: notConfigured }),
  ]);
  const overview: MarketOverview | null = overviewResult.ok ? overviewResult.value : null;
  // Selection and breadth see crypto only; a pinned tokenized stock is still scanned (holdings bypass selection).
  const spotUniverse = overview?.tickers.filter((ticker) => !tokenized.symbols.has(ticker.symbol)) ?? null;
  const futuresUniverse = futuresSelection.universe;
  const provider = futuresSelection.provider;

  const binanceFuturesHealth = futuresSelection.attempts.BINANCE ?? { state: "not_configured", detail: `provider preference ${params.futuresProvider}` };
  const futuresHealth: SourceStatus = futuresUniverse
    ? { ...futuresUniverse.health, detail: [futuresUniverse.health.detail, `provider ${provider?.label}`].filter(Boolean).join("; ") }
    : { state: "failed", detail: "no perpetual provider available", critical: wantFutures };

  if ((wantSpot && !overview && params.market === "spot") || (params.market === "futures" && !futuresUniverse) || (params.market === "combined" && !overview && !futuresUniverse)) {
    const message = !overview && wantSpot ? errorMessage(overviewResult.ok ? null : overviewResult.error) : "Perpetual futures data unavailable";
    return {
      status: 502,
      body: {
        error: message,
        schemaVersion: SCHEMA_VERSION,
        market: params.market,
        scannedAt: new Date(now()).toISOString(),
        durationMs: now() - startedAt,
        sourceHealth: {
          binanceSpot: overview ? overview.health : { state: "failed", detail: overviewResult.ok ? undefined : errorMessage(overviewResult.error), errorCategory: overviewResult.ok ? undefined : errorCategory(overviewResult.error), critical: wantSpot },
          gateSpot: { state: "failed", detail: "not reached" },
          binanceFutures: binanceFuturesHealth,
          announcements: { state: "failed", detail: "not reached" },
          futures: futuresHealth,
          gateFutures: futuresSelection.attempts.GATE ?? { state: "not_configured" },
        },
      },
    };
  }

  const spotCandidates = wantSpot && spotUniverse && !deps.holdingsOnly ? rankCandidates(spotUniverse, { deepScanCount: params.limit }) : [];
  const futuresCandidates = wantFutures && futuresUniverse && !deps.holdingsOnly ? rankCandidates(futuresUniverse.tickers.map(futuresAsTicker), { deepScanCount: provider?.exchange === "GATE" ? Math.min(params.limit, GATE_PERP_MAX_DEEP_SCAN) : params.limit, seed: `futures:${new Date(now()).toISOString().slice(0, 10)}` }) : [];
  const futuresBySymbol = new Map(futuresUniverse?.tickers.map((ticker) => [ticker.instrument.symbol, ticker]) ?? []);
  const spotBySymbol = new Map(overview?.tickers.map((ticker) => [ticker.symbol, ticker]) ?? []);

  // Pinned holdings bypass candidate selection (never validation). Venue is chosen per instrument and recorded in its identity.
  const holdings = deps.holdings ?? parseHoldings();
  const holdingSet = new Set(holdings);
  const pin = (list: ScanCandidate[], ticker: MarketTicker, venueNote?: string) => {
    const existing = list.find((candidate) => candidate.symbol === ticker.symbol);
    const reasons = [HOLDING_REASON, ...(venueNote ? [venueNote] : [])];
    if (existing) existing.candidateReasons = [...reasons, ...existing.candidateReasons.filter((reason) => !reasons.includes(reason))];
    else list.push({ ...ticker, candidateReasons: [...reasons, `24h volume $${Math.round(ticker.quoteVolume).toLocaleString("en-US")}`], discoveryScore: 0 });
  };
  const gateSpotHoldings: string[] = [];
  if (wantSpot && overview) {
    for (const symbol of holdings) {
      const ticker = spotBySymbol.get(symbol);
      if (ticker) pin(spotCandidates, ticker);
      else gateSpotHoldings.push(symbol);
    }
  }
  // Perp holdings missing from the selected provider are loaded from Gate USDT perpetuals only (explicitly labelled).
  type PerpJob = { candidate: ScanCandidate; ticker: FuturesTicker; provider: FuturesProvider };
  const perpJobs: PerpJob[] = [];
  const secondaryBySymbol = new Map<string, FuturesTicker>();
  const holdingFailures: FailureDetail[] = [];
  if (wantFutures && futuresUniverse && provider) {
    const missing = holdings.filter((symbol) => !futuresBySymbol.has(symbol));
    for (const symbol of holdings) {
      const ticker = futuresBySymbol.get(symbol);
      if (ticker) pin(futuresCandidates, futuresAsTicker(ticker));
    }
    const gateProvider = deps.providers?.gate ?? gateUsdtProvider;
    if (missing.length > 0 && provider.exchange !== "GATE") {
      const secondary = await gateProvider.loadUniverse(fetcher);
      for (const ticker of secondary.tickers) secondaryBySymbol.set(ticker.instrument.symbol, ticker);
    }
    for (const symbol of missing) {
      const ticker = secondaryBySymbol.get(symbol);
      if (ticker) {
        const candidates: ScanCandidate[] = [];
        pin(candidates, futuresAsTicker(ticker), `${gateProvider.label} (not listed on ${provider.label})`);
        perpJobs.push({ candidate: candidates[0], ticker, provider: gateProvider });
      } else {
        holdingFailures.push({ symbol, marketType: "USDT_PERPETUAL", category: "validation", message: `Holding not listed as a tradable USDT perpetual on ${provider.label}${provider.exchange !== "GATE" ? " or Gate" : ""}` });
      }
    }
  }
  if (provider) perpJobs.unshift(...futuresCandidates.map((candidate) => ({ candidate, ticker: futuresBySymbol.get(candidate.symbol)!, provider })));

  // Stage 2: metadata, cross-reference and market context.
  const [gate, spotInstruments, btc, eth, btcRegimeResult] = await Promise.all([
    wantSpot ? fetchGateTickers(fetcher) : Promise.resolve({ prices: new Map<string, number>(), health: notConfigured }),
    wantSpot ? getSpotInstruments(spotCandidates.map((candidate) => candidate.symbol), fetcher) : Promise.resolve({ instruments: new Map<string, Instrument>(), health: notConfigured }),
    getMultiTimeframeKlines("BTCUSDT", fetcher).catch(() => null),
    getMultiTimeframeKlines("ETHUSDT", fetcher).catch(() => null),
    wantSpot ? getBtcRegime(fetcher, now()).then((value) => ({ value, error: value ? null : "BTC daily history short, gapped or stale" }), (error) => ({ value: null, error: errorMessage(error) })) : Promise.resolve({ value: null, error: null }),
  ]);
  const btcRegime = btcRegimeResult.value;
  const contexts = btc ? { LONG: computeMarketContext(btc, "LONG"), SHORT: computeMarketContext(btc, "SHORT") } : { LONG: undefined, SHORT: undefined };
  const ethContext = eth ? computeMarketContext(eth, "LONG") : null;
  const benchmark = btc ? { symbol: "BTCUSDT", ...btc } : null;

  const failures: FailureDetail[] = [...holdingFailures];
  const spotFunnel: FunnelStats | null = wantSpot ? { eligible: spotUniverse?.length ?? 0, selected: spotCandidates.length, excludedByStatus: 0, scanned: 0, failed: 0, excludedExamples: [] } : null;
  const futuresFunnel: FunnelStats | null = wantFutures ? { eligible: futuresUniverse?.tickers.length ?? 0, selected: futuresCandidates.length, excludedByStatus: futuresUniverse?.excluded.length ?? 0, scanned: 0, failed: 0, excludedExamples: futuresUniverse?.excluded.slice(0, 10) ?? [] } : null;

  const spotTargets = spotCandidates.filter((candidate) => {
    const instrument = spotInstruments.instruments.get(candidate.symbol);
    if (instrument && instrument.status !== "TRADING") {
      spotFunnel!.excludedByStatus++;
      spotFunnel!.excludedExamples.push({ symbol: candidate.symbol, reason: `status ${instrument.status}` });
      return false;
    }
    return true;
  });

  // Breadth sample keyed by base symbol so combined mode does not double-count spot and perp of one asset.
  const samples = new Map<string, { h1: Candle[]; h4: Candle[] }>();
  type Job =
    | { marketType: "SPOT"; venue: "BINANCE"; symbol: string; candidate: ScanCandidate }
    | { marketType: "SPOT"; venue: "GATE"; symbol: string }
    | ({ marketType: "USDT_PERPETUAL"; symbol: string } & PerpJob);
  const jobs: Job[] = [
    // Longest request chain first, so it does not extend the scan after every other job has finished.
    ...gateSpotHoldings.map((symbol) => ({ marketType: "SPOT" as const, venue: "GATE" as const, symbol })),
    ...spotTargets.map((candidate) => ({ marketType: "SPOT" as const, venue: "BINANCE" as const, symbol: candidate.symbol, candidate })),
    ...perpJobs.map((job) => ({ marketType: "USDT_PERPETUAL" as const, symbol: job.candidate.symbol, ...job })),
  ];

  const settled = await mapWithConcurrency(jobs, CONCURRENCY, async (job): Promise<ScanResult | null> => {
    const result = await runJob(job);
    if (result && holdingSet.has(job.symbol)) {
      result.holding = true;
      if (!result.candidateReasons.includes(HOLDING_REASON)) result.candidateReasons = [HOLDING_REASON, ...result.candidateReasons];
    }
    return result;
  });

  async function runJob(job: Job): Promise<ScanResult | null> {
    // Holdings that were not organically selected stay out of the breadth sample.
    const sampleable = !holdingSet.has(job.symbol) || ("candidate" in job && job.candidate.discoveryScore > 0);
    if (job.marketType === "SPOT" && job.venue === "GATE") {
      const snapshot = await getGateSpotSnapshot(job.symbol, fetcher);
      const candles = await getGateSpotMultiTimeframe(snapshot.instrument.nativeSymbol, fetcher);
      const perp = futuresBySymbol.get(job.symbol) ?? secondaryBySymbol.get(job.symbol);
      const reference = perp?.lastPrice ?? null;
      const discrepancy = reference ? Math.abs(snapshot.lastPrice - reference) / reference : null;
      if (discrepancy !== null && discrepancy > 0.03) throw new MarketDataError(`${job.symbol} Gate spot price diverges ${(discrepancy * 100).toFixed(2)}% from its perpetual`, "validation", "validation");
      const priceValidation: PriceValidation = {
        price: snapshot.lastPrice, priceSource: "gate_ticker", binancePrice: null, gatePrice: snapshot.lastPrice,
        priceDiscrepancyPct: discrepancy, priceValidated: false, priceValidationStatus: "GATE_ONLY",
      };
      return scanSymbol(job.symbol, candles, {
        priceChangePercent: snapshot.priceChangePercent24h,
        quoteVolume: snapshot.quoteVolume24h,
        livePrice: snapshot.lastPrice,
        candidateReasons: [HOLDING_REASON, "Gate spot (not listed on Binance spot)", `24h volume $${Math.round(snapshot.quoteVolume24h).toLocaleString("en-US")}`],
        priceValidation,
      }, {
        funding: perp ? toFundingSignal(job.symbol, perp.fundingRate, perp.fundingIntervalHours) : undefined,
        marketContext: contexts.LONG,
        side: "LONG",
        marketType: "SPOT",
        btcRegime,
        instrument: snapshot.instrument,
        benchmark,
        takerFeeRate: snapshot.takerFeeRate,
        spreadBook: { bid: snapshot.bid, ask: snapshot.ask },
        now: now(),
      });
    }
    if (job.marketType === "SPOT") {
      const { candidate } = job;
      // BTC and ETH were loaded moments ago for market context: do not request them twice.
      const loaded = candidate.symbol === "BTCUSDT" ? btc : candidate.symbol === "ETHUSDT" ? eth : null;
      const candles = loaded ?? await getMultiTimeframeKlines(candidate.symbol, fetcher);
      if (sampleable) samples.set(candidate.symbol, { h1: candles.h1, h4: candles.h4 });
      const priceValidation = validatePrice(candidate.lastPrice, gate.prices.get(candidate.symbol) ?? null, candles.h1);
      if (priceValidation.priceValidationStatus === "PRICE_MISMATCH") throw new MarketDataError(`${candidate.symbol} failed cross-exchange price validation`, "validation", "validation");
      if (priceValidation.priceValidationStatus === "NO_VALID_PRICE") throw new MarketDataError(`${candidate.symbol} has no trustworthy price`, "validation", "validation");
      const perp = futuresBySymbol.get(candidate.symbol);
      return scanSymbol(candidate.symbol, candles, {
        priceChangePercent: candidate.priceChangePercent,
        quoteVolume: candidate.quoteVolume,
        livePrice: candidate.lastPrice,
        candidateReasons: candidate.candidateReasons,
        priceValidation,
      }, {
        // Cross-market context: perpetual funding for the same base asset, labelled in evidence detail.
        funding: perp ? toFundingSignal(candidate.symbol, perp.fundingRate, perp.fundingIntervalHours) : undefined,
        marketContext: contexts.LONG,
        side: "LONG",
        marketType: "SPOT",
        btcRegime,
        instrument: spotInstruments.instruments.get(candidate.symbol) ?? unknownSpotInstrument(candidate.symbol),
        benchmark,
        now: now(),
      });
    }
    const { candidate, ticker, provider: perpProvider } = job;
    const [m15, h1, h4] = await Promise.all([
      perpProvider.getKlines(ticker.instrument, "15m", KLINES_LIMIT, fetcher),
      perpProvider.getKlines(ticker.instrument, "1h", KLINES_LIMIT, fetcher),
      perpProvider.getKlines(ticker.instrument, "4h", KLINES_LIMIT, fetcher),
    ]);
    if (sampleable && !samples.has(candidate.symbol)) samples.set(candidate.symbol, { h1, h4 });
    const openInterest = await perpProvider.getOpenInterestHistory(ticker.instrument, 25, fetcher).catch(() => null);
    const check = validateFuturesPrice(ticker);
    if (!check.ok) throw new MarketDataError(`${candidate.symbol} perpetual last price diverges ${((check.divergence ?? 0) * 100).toFixed(2)}% from mark`, "validation", "validation");
    const priceValidation: PriceValidation = {
      price: ticker.lastPrice,
      priceSource: "futures_last",
      binancePrice: null,
      gatePrice: null,
      priceDiscrepancyPct: check.divergence,
      priceValidated: check.status === "VALIDATED",
      priceValidationStatus: check.status === "VALIDATED" ? "VALIDATED" : "MARK_UNAVAILABLE",
    };
    const priceChange24h = h1.length > 24 ? (h1.at(-1)!.close / h1.at(-25)!.close - 1) * 100 : null;
    const derivatives = buildDerivativesContext(ticker, openInterest, spotBySymbol.get(candidate.symbol)?.lastPrice ?? null, priceChange24h);
    const result = scanPerpetual(candidate.symbol, { m15, h1, h4 }, {
      priceChangePercent: candidate.priceChangePercent,
      quoteVolume: candidate.quoteVolume,
      candidateReasons: candidate.candidateReasons,
      priceValidation,
    }, {
      funding: toFundingSignal(candidate.symbol, ticker.fundingRate, ticker.fundingIntervalHours),
      contexts,
      instrument: ticker.instrument,
      benchmark,
      derivatives,
      takerFeeRate: ticker.takerFeeRate,
      spreadBook: { bid: ticker.bid, ask: ticker.ask },
      fundingRate: ticker.fundingRate,
      fundingIntervalHours: ticker.fundingIntervalHours,
      btcRegime,
      now: now(),
    });
    if (result && derivatives.lastMarkDivergencePct !== null && Math.abs(derivatives.lastMarkDivergencePct) > 0.5) {
      result.setup.warnings.push(`Last price differs ${derivatives.lastMarkDivergencePct.toFixed(2)}% from mark price`);
    }
    if (result && derivatives.spotPerpPremiumPct !== null && Math.abs(derivatives.spotPerpPremiumPct) > 3) {
      result.setup.warnings.push(`Perpetual trades ${derivatives.spotPerpPremiumPct.toFixed(2)}% from Binance spot (unsynchronized snapshots)`);
    }
    return result;
  }

  const results: ScanResult[] = [];
  settled.forEach((item, index) => {
    const job = jobs[index];
    const funnel = job.marketType === "SPOT" ? spotFunnel : futuresFunnel;
    if (item.status === "fulfilled") {
      if (item.value) { results.push(item.value); if (funnel) funnel.scanned++; }
    } else {
      failures.push(failure(job.symbol, job.marketType, item.reason));
      if (funnel) funnel.failed++;
    }
  });
  results.sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || b.setup.qualityScore - a.setup.qualityScore || a.symbol.localeCompare(b.symbol) || (a.marketType ?? "").localeCompare(b.marketType ?? ""));

  const breadthChanges = spotUniverse?.map((ticker) => ticker.priceChangePercent) ?? futuresUniverse?.tickers.map((ticker) => ticker.priceChangePercent24h) ?? [];
  const breadth = breadthChanges.length || samples.size
    ? computeBreadth(breadthChanges, [...samples.values()], btc && contexts.LONG ? { h1: btc.h1, trend4h: contexts.LONG.btcTrend4h, volatility: contexts.LONG.btcVolatility } : null)
    : null;

  const sourceHealth: SourceHealth = {
    binanceSpot: overview
      ? (btc ? { ...overview.health, critical: wantSpot } : { state: "degraded", detail: "BTC market context was unavailable", critical: wantSpot })
      : { state: "failed", detail: overviewResult.ok ? undefined : errorMessage(overviewResult.error), errorCategory: overviewResult.ok ? undefined : errorCategory(overviewResult.error), critical: wantSpot },
    gateSpot: gate.health,
    binanceFutures: binanceFuturesHealth,
    announcements: announcements.health,
    spotInstruments: spotInstruments.health,
    tokenizedStocks: tokenized.health,
    futures: futuresHealth,
    gateFutures: futuresSelection.attempts.GATE ?? { state: "not_configured", detail: futuresSelection.provider?.exchange === "BINANCE" ? "not needed: Binance USD-M available" : undefined },
    btcDaily: !wantSpot ? { state: "not_configured", detail: "only used by the spot BTC gate" }
      : btcRegime ? { state: "ok", detail: `BTC ${btcRegime.aboveSma100 ? "above" : "below"} 100-day average` }
        : { state: "failed", detail: `${btcRegimeResult.error ?? "unavailable"}; spot signals blocked (fail closed)` },
  };

  return {
    status: 200,
    body: {
      schemaVersion: SCHEMA_VERSION,
      signalVersion: SIGNAL_VERSION,
      market: params.market,
      scannedAt: new Date(now()).toISOString(),
      durationMs: now() - startedAt,
      candidateUniverseCount: spotUniverse?.length ?? 0,
      futuresUniverseCount: futuresUniverse?.tickers.length ?? 0,
      deepScanCount: jobs.length,
      successfulScanCount: results.length,
      failedScanCount: failures.length,
      btcRegime,
      sourceHealth,
      futuresProvider: provider?.label ?? null,
      announcements: announcements.announcements,
      breadth,
      marketContext: { btc: contexts.LONG ?? null, eth: ethContext },
      symbolCount: results.length,
      candidateCount: jobs.length,
      failures: failures.map((item) => `${item.marketType === "SPOT" ? "Spot" : "Perp"} ${item.symbol}: ${item.message}`),
      failureDetails: failures,
      funnel: { spot: spotFunnel, futures: futuresFunnel },
      requestStats: { total: telemetry.requests, retries: telemetry.retries, bySource: telemetry.bySource, budget: telemetry.budget },
      results,
    },
  };
}
