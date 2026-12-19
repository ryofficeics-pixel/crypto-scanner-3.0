# Deployment

Status: **not deployed** by this change (deployment not authorized). Branch: `claude/bold-thompson-fnxhd0`.

Pre-deploy gate
```
npm ci && npm run typecheck && npm test && npm run build && npx playwright install chromium && npm run e2e -- --trace off
```

Vercel
- Framework: Next.js; `vercel.json` sets `app/api/scan/route.ts` `maxDuration: 60`.
- Env (optional, non-secret): `FUTURES_PROVIDER=auto|binance|gate`. Default `auto`.
- No secrets or keys required.
- Region note: `fapi.binance.com` returns HTTP 451 from US regions → `auto` falls back to Gate. To use Binance USD-M, deploy to a permitted region and verify `sourceHealth.futures`.

Post-deploy smoke
```
curl -s "$URL/api/scan?market=spot"     | jq '.schemaVersion,.successfulScanCount,.sourceHealth'
curl -s "$URL/api/scan?market=futures"  | jq '.futuresProvider,.successfulScanCount,.requestStats.total'
curl -s "$URL/api/scan?market=combined" | jq '.breadth.regime,.durationMs'
curl -s -o /dev/null -w '%{http_code}\n' "$URL/api/scan?market=bad"   # expect 400
```
Expect: 200, duration < 10 s, requests < 400, provider recorded.
