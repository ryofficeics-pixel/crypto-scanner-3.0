/** Splits wall time of real scans into CPU and network wait. Live: hits public exchange endpoints once per market mode. */
import { runScan, type ScanMarket } from "@/lib/scan/run-scan";
async function main() {
  for (const market of (process.argv[2]?.split(",") ?? ["spot", "futures", "combined", "holdings"]) as Array<ScanMarket | "holdings">) {
    const cpu = process.cpuUsage();
    const t = performance.now();
    const { status, body } = await runScan({ market: market === "holdings" ? "combined" : market, limit: market === "combined" ? 40 : 60, futuresProvider: "gate" }, { holdingsOnly: market === "holdings" });
    const wall = performance.now() - t;
    const used = process.cpuUsage(cpu);
    const b = body as { successfulScanCount: number; requestStats: { total: number; retries: number } };
    console.log(JSON.stringify({ market, status, wallMs: Math.round(wall), cpuMs: Math.round((used.user + used.system) / 1000), scanned: b.successfulScanCount, requests: b.requestStats?.total, retries: b.requestStats?.retries, responseKB: Math.round(JSON.stringify(body).length / 1024) }));
  }
}
main();
