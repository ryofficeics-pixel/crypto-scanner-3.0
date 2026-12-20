import type { MarketTicker, ScanCandidate } from "./types";

export interface CandidateOptions {
  deepScanCount?: number;
  explorationSlots?: number;
  seed?: string;
}

function stableHash(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function describeCandidate(ticker: MarketTicker): string[] {
  const reasons: string[] = [];
  if (ticker.shortTermChangePercent !== null) {
    reasons.push(`1h move ${ticker.shortTermChangePercent >= 0 ? "+" : ""}${ticker.shortTermChangePercent.toFixed(1)}%`);
  }
  reasons.push(`24h volume $${Math.round(ticker.quoteVolume).toLocaleString("en-US")}`);
  if (Math.abs(ticker.priceChangePercent) >= 5) {
    reasons.push(`24h move ${ticker.priceChangePercent >= 0 ? "+" : ""}${ticker.priceChangePercent.toFixed(1)}%`);
  }
  return reasons;
}

/** Deep-scan bounds per market (6.7.0: widened from 20–35). */
export const MIN_DEEP_SCAN = 20;
export const MAX_DEEP_SCAN = 100;

export function rankCandidates(
  tickers: MarketTicker[],
  options: CandidateOptions = {}
): ScanCandidate[] {
  const deepScanCount = Math.min(MAX_DEEP_SCAN, Math.max(MIN_DEEP_SCAN, options.deepScanCount ?? 25));
  const explorationSlots = Math.min(5, Math.max(0, options.explorationSlots ?? 3));
  const seed = options.seed ?? new Date().toISOString().slice(0, 10);

  const ranked = tickers
    .filter((ticker) => ticker.lastPrice > 0 && ticker.quoteVolume >= 500_000)
    .map((ticker) => {
      const volumeScore = Math.max(0, Math.log10(ticker.quoteVolume) - 4);
      const move1h = Math.min(30, Math.abs(ticker.shortTermChangePercent ?? 0));
      const move24h = Math.min(60, Math.abs(ticker.priceChangePercent));
      return {
        ...ticker,
        candidateReasons: describeCandidate(ticker),
        discoveryScore: volumeScore * 8 + move1h * 2.5 + move24h * 0.5,
      };
    })
    .sort((a, b) => b.discoveryScore - a.discoveryScore || a.symbol.localeCompare(b.symbol));

  if (ranked.length <= deepScanCount) return ranked;

  const coreCount = deepScanCount - explorationSlots;
  const core = ranked.slice(0, coreCount);
  const exploration = ranked
    .slice(coreCount)
    .sort((a, b) => stableHash(`${seed}:${a.symbol}`) - stableHash(`${seed}:${b.symbol}`))
    .slice(0, explorationSlots)
    .map((ticker) => ({
      ...ticker,
      candidateReasons: [...ticker.candidateReasons, `deterministic exploration ${seed}`],
    }));

  return [...core, ...exploration];
}
