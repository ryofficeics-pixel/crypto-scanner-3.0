import { NextResponse } from "next/server";
import { getChartCandles, parseChartRequest } from "@/lib/market/chart-candles";
import { errorMessage, MarketDataError } from "@/lib/market/http";
import { clientKey, InstanceRateLimiter } from "@/lib/scan/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const limiter = new InstanceRateLimiter(60, 60_000);

export async function GET(request: Request) {
  const rate = limiter.check(clientKey(request));
  if (!rate.allowed) return NextResponse.json({ error: "Too many requests. Retry later." }, { status: 429, headers: { "retry-after": String(rate.retryAfterSeconds) } });
  let parsed;
  try {
    parsed = parseChartRequest(new URL(request.url).searchParams);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid request" }, { status: 400 });
  }
  try {
    const candles = await getChartCandles(parsed);
    return NextResponse.json(candles, { headers: { "cache-control": "public, max-age=30" } });
  } catch (error) {
    const message = error instanceof MarketDataError ? errorMessage(error) : error instanceof Error ? error.message : "Candles unavailable";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
