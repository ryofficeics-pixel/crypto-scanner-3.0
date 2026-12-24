/** Request timeline of one live scan: shows which sources hold up the pipeline. */
import { runScan, type ScanMarket } from "@/lib/scan/run-scan";
async function main() {
  const t0 = performance.now();
  const groups = new Map<string, { n: number; first: number; last: number; slowest: number; bytes: number }>();
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${url.host}${url.pathname.replace(/[A-Z0-9]+_USDT$/, "*")}`;
    const start = performance.now();
    let bytes = 0;
    try { const r = await fetch(input, init); const body = await r.text(); bytes = body.length; return new Response(body, { status: r.status, headers: r.headers }); }
    finally {
      const end = performance.now(), g = groups.get(key) ?? { n: 0, first: Infinity, last: 0, slowest: 0, bytes: 0 };
      groups.set(key, { n: g.n + 1, first: Math.min(g.first, start - t0), last: Math.max(g.last, end - t0), slowest: Math.max(g.slowest, end - start), bytes: g.bytes + bytes });
    }
  };
  await runScan({ market: (process.argv[2] ?? "spot") as ScanMarket, limit: 60, futuresProvider: "auto" }, { fetcher });
  console.log("total", Math.round(performance.now() - t0), "ms");
  for (const [k, g] of [...groups].sort((a, b) => a[1].first - b[1].first)) console.log(k.padEnd(62), `n=${g.n}`.padEnd(7), `${Math.round(g.first)}→${Math.round(g.last)}ms`.padEnd(14), `slowest ${Math.round(g.slowest)}ms`, `${Math.round(g.bytes / 1024)}KB`);
}
main();
