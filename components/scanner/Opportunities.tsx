"use client";

import type { ScanResult } from "@/lib/scoring";
import { isPerp, resultKey } from "./format";
import { OpportunityCard } from "./OpportunityCard";
import { rankOpportunities } from "./Overview";
import type { ScanMarket, ScanResponse } from "./types";
import { Notice, Section, Skeleton } from "./ui";

function Group({ title, id, items, onOpen }: { title: string; id: string; items: ScanResult[]; onOpen: (key: string) => void }) {
  return (
    <Section title={`${title} · ${items.length}`} id={id}>
      {items.length === 0 ? <Notice tone="neutral">No valid setup in this market right now.</Notice> : (
        <div className="cards">{items.map((result) => <OpportunityCard key={resultKey(result)} result={result} onOpen={onOpen} />)}</div>
      )}
    </Section>
  );
}

export function Opportunities({ market, data, onOpen }: { market: ScanMarket; data: ScanResponse | null; onOpen: (key: string) => void }) {
  if (!data) return <Skeleton lines={6} />;
  const ranked = rankOpportunities(data.results);
  const spot = ranked.filter((result) => !isPerp(result));
  const perp = ranked.filter(isPerp);
  return (
    <>
      <p className="hint">Ready or waiting-entry setups with a valid direction, Ready first, then by quality score (a heuristic rank, not a probability). Watch, invalid and degraded results are in Scanner.</p>
      {market !== "futures" && <Group title="Spot · long only" id="opp-spot" items={spot} onOpen={onOpen} />}
      {market !== "spot" && <Group title="Perpetuals · long / short" id="opp-perp" items={perp} onOpen={onOpen} />}
    </>
  );
}
