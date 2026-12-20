import { NextResponse } from "next/server";
import { holdingsScanParams, runScan } from "@/lib/scan/run-scan";
import { clientKey, InstanceRateLimiter } from "@/lib/scan/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Pinned holdings in spot and perpetual markets, same engine and validation as /api/scan (no candidate selection).
const limiter = new InstanceRateLimiter(10, 60_000);

export async function GET(request: Request) {
  const rate = limiter.check(clientKey(request));
  if (!rate.allowed) return NextResponse.json({ error: "Too many requests. Retry later." }, { status: 429, headers: { "retry-after": String(rate.retryAfterSeconds) } });
  try {
    const { status, body } = await runScan(holdingsScanParams(), { holdingsOnly: true });
    return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Holdings scan failed unexpectedly", scannedAt: new Date().toISOString() }, { status: 500 });
  }
}
