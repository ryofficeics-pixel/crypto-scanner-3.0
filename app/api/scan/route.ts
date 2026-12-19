import { NextResponse } from "next/server";
import { parseScanParams, runScan } from "@/lib/scan/run-scan";
import { clientKey, InstanceRateLimiter } from "@/lib/scan/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Best-effort, per serverless instance. See docs/audit/SECURITY_AND_OPERATIONS.md.
const limiter = new InstanceRateLimiter(10, 60_000);

export async function GET(request: Request) {
  const rate = limiter.check(clientKey(request));
  if (!rate.allowed) {
    return NextResponse.json({ error: "Too many scan requests. Retry later." }, { status: 429, headers: { "retry-after": String(rate.retryAfterSeconds) } });
  }
  const parsed = parseScanParams(new URL(request.url));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const { status, body } = await runScan(parsed.params);
    return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
  } catch {
    // Unexpected internal error: do not leak stack traces or provider URLs.
    return NextResponse.json({ error: "Scan failed unexpectedly", scannedAt: new Date().toISOString() }, { status: 500 });
  }
}
