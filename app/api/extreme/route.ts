import { NextResponse } from "next/server";
import { getExtremeSignal } from "@/lib/strategies/extreme-live";
import { errorMessage, MarketDataError } from "@/lib/market/http";
import { clientKey, InstanceRateLimiter } from "@/lib/scan/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const limiter = new InstanceRateLimiter(20, 60_000);

export async function GET(request: Request) {
  const rate = limiter.check(clientKey(request));
  if (!rate.allowed) return NextResponse.json({ error: "Too many requests. Retry later." }, { status: 429, headers: { "retry-after": String(rate.retryAfterSeconds) } });
  try {
    const signal = await getExtremeSignal();
    return NextResponse.json(signal, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    // Fail closed: no signal without fresh, complete BTC daily data.
    const message = error instanceof MarketDataError ? errorMessage(error) : "Extreme signal failed unexpectedly";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
