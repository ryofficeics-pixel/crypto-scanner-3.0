import { NextResponse } from "next/server";
import { getMarketOverview, getMultiTimeframeKlines } from "@/lib/market/binance";
import { rankCandidates } from "@/lib/market/candidates";
import { fetchGateTickers, validatePrice } from "@/lib/market/gate";
import { getFundingSignals } from "@/lib/futures";
import { computeMarketContext, scanSymbol } from "@/lib/scoring";
import { getNewListingAnnouncementsWithHealth } from "@/lib/announcements";
import type { SourceHealth } from "@/lib/market/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function requestedDepth(request: Request): number {
  const raw = Number(new URL(request.url).searchParams.get("limit") ?? 25);
  return Number.isFinite(raw) ? Math.min(35, Math.max(20, Math.trunc(raw))) : 25;
}

export async function GET(request: Request) {
  const startedAt = Date.now();
  try {
    const overview = await getMarketOverview();
    const candidates = rankCandidates(overview.tickers, { deepScanCount: requestedDepth(request) });
    const [gate, funding, announcements, btc] = await Promise.all([
      fetchGateTickers(),
      getFundingSignals(),
      getNewListingAnnouncementsWithHealth(),
      getMultiTimeframeKlines("BTCUSDT").catch(() => null),
    ]);

    const sourceHealth: SourceHealth = {
      binanceSpot: btc ? overview.health : { state: "degraded", detail: "BTC market context was unavailable" },
      gateSpot: gate.health,
      binanceFutures: funding.health,
      announcements: announcements.health,
    };
    const marketContext = btc ? computeMarketContext(btc) : undefined;
    const settled: PromiseSettledResult<ReturnType<typeof scanSymbol>>[] = [];
    const concurrency = 6;

    for (let index = 0; index < candidates.length; index += concurrency) {
      const batch = candidates.slice(index, index + concurrency);
      const batchResults = await Promise.allSettled(batch.map(async (ticker) => {
        const candles = await getMultiTimeframeKlines(ticker.symbol);
        const priceValidation = validatePrice(ticker.lastPrice, gate.prices.get(ticker.symbol) ?? null, candles.h1);
        if (priceValidation.priceValidationStatus === "PRICE_MISMATCH") {
          throw new Error(`${ticker.symbol} failed cross-exchange price validation`);
        }
        if (priceValidation.priceValidationStatus === "NO_VALID_PRICE") {
          throw new Error(`${ticker.symbol} has no trustworthy price`);
        }
        return scanSymbol(
          ticker.symbol,
          candles,
          {
            priceChangePercent: ticker.priceChangePercent,
            quoteVolume: ticker.quoteVolume,
            livePrice: ticker.lastPrice,
            candidateReasons: ticker.candidateReasons,
            priceValidation,
          },
          { funding: funding.rates.get(ticker.symbol), marketContext }
        );
      }));
      settled.push(...batchResults);
    }

    const results = settled
      .filter((item): item is PromiseFulfilledResult<NonNullable<ReturnType<typeof scanSymbol>>> => item.status === "fulfilled" && item.value !== null)
      .map((item) => item.value);
    const failures = settled
      .filter((item): item is PromiseRejectedResult => item.status === "rejected")
      .map((item) => item.reason instanceof Error ? item.reason.message : "candidate scan failed");
    const tierOrder = { S: 0, A: 1, B: 2, NONE: 3 } as const;
    results.sort((a, b) => tierOrder[a.tier] - tierOrder[b.tier] || b.setup.qualityScore - a.setup.qualityScore || a.symbol.localeCompare(b.symbol));

    return NextResponse.json({
      scannedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      candidateUniverseCount: overview.tickers.length,
      deepScanCount: candidates.length,
      successfulScanCount: results.length,
      failedScanCount: failures.length,
      sourceHealth,
      announcements: announcements.announcements,
      symbolCount: results.length,
      candidateCount: candidates.length,
      failures,
      results,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Scan failed";
    return NextResponse.json({
      error: message,
      scannedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      sourceHealth: {
        binanceSpot: { state: "failed", detail: message },
        gateSpot: { state: "failed", detail: "not reached" },
        binanceFutures: { state: "failed", detail: "not reached" },
        announcements: { state: "failed", detail: "not reached" },
      },
    }, { status: 502 });
  }
}
