# Deployment

Status: **deployed 2026-12-20** — `master` fast-forwarded to `d220845`; Vercel production (iad1) READY on both projects:
- `crypto-scanner-3-0` → https://crypto-scanner-3-0.vercel.app
- `crypto-scanner` → https://crypto-scanner-ochre.vercel.app

Preview smoke (same commit, iad1): spot 200 / 3.2 s / 92 req; futures 200 / 4.7 s / 118 req, **Binance USD-M reachable from iad1** (no Gate fallback needed); combined 200 / 5.8 s / 157 req; bad param 400; spot results LONG/NEUTRAL only; announcements failed (optional). CI `verify` + `e2e` green.

Pre-deploy gate
```
npm ci && npm run typecheck && npm test && npm run build && npx playwright install chromium && npm run e2e -- --trace off
```

Vercel
- Framework: Next.js; `vercel.json` sets `app/api/scan/route.ts` `maxDuration: 60`.
- Env (optional, non-secret): `FUTURES_PROVIDER=auto|binance|gate` (default `auto`); `HOLDINGS=ZEREBROUSDT,EVAAUSDT` (default; comma list, max 10, empty disables).
- No secrets or keys required.
- Region: `vercel.json` pins functions to **`hnd1` (Tokyo)**. `fapi.binance.com` returns HTTP 451 to US regions (`iad1` production scans 2026-12-20 02:36Z and 03:40Z both failed `geo_restricted` → Gate fallback). Verified on preview in `hnd1`: 3/3 scans `futuresProvider: Binance USD-M`, 0.8–1.4 s. Do not move to a US region; `auto` still falls back to Gate if Binance fails.

Post-deploy smoke
```
curl -s "$URL/api/scan?market=spot"     | jq '.schemaVersion,.successfulScanCount,.sourceHealth'
curl -s "$URL/api/scan?market=futures"  | jq '.futuresProvider,.successfulScanCount,.requestStats.total'
curl -s "$URL/api/scan?market=combined" | jq '.breadth.regime,.durationMs'
curl -s -o /dev/null -w '%{http_code}\n' "$URL/api/scan?market=bad"   # expect 400
```
Expect: 200, duration < 10 s, requests < 400, provider recorded.
