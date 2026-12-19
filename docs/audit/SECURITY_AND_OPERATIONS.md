# Security and operations

- No exchange credentials, no order placement, no withdrawals, no account endpoints. Public data only.
- No secrets in repo. Optional env: `FUTURES_PROVIDER=auto|binance|gate` (non-secret).
- Headers (`next.config.js`): X-Content-Type-Options nosniff, X-Frame-Options DENY, Referrer-Policy no-referrer, Permissions-Policy (camera/mic/geo/payment off); CSP in production only; `poweredByHeader: false`.
- `/api/scan`: input validation → 400; rate limit 10/min per instance → 429; unexpected errors → generic 500 (no stack); `cache-control: no-store`.
- Outbound: timeout, bounded retries with jitter, Retry-After ≤ 2 s honored, no retry on 418/451, per-scan request budget 400.
- Error categories: `timeout`, `network`, `rate_limited`, `ip_banned`, `geo_restricted`, `http_4xx`, `http_5xx`, `malformed`, `budget_exceeded`, `validation`.
- Dependencies: `next` 16.5.3. Residual dev-only advisories in vitest 3 toolchain (see FINDINGS R7).
- Limits: rate limiter and budget are per serverless instance; no shared cache. Acceptable for research use, not abuse-proof.
