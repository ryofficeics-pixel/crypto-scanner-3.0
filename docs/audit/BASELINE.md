# Baseline (pre-change)

Commit audited: `5e27758` (chore: label UI as version 3.1). Date: 2026-12-19. Node 22 local; CI Node 20.

| Check | Result |
|---|---|
| `npm ci` | pass |
| `npm run typecheck` | pass |
| `npm test` | 25/25 pass |
| `npm run build` | pass |
| `npm audit` | 9 vulnerabilities, 4 critical (next 16.3.4, vite, vitest/tinypool) |
| E2E | none existed |
| `public/` | absent, but `app/layout.tsx` referenced manifest + icons → 404s |

Baseline facts
- Spot-only, long-only scanner; SIGNAL_VERSION `v5.0.0`; UI title said v3.1 (mismatch).
- Required source: Binance spot REST. Optional: Gate spot tickers, Binance USD-M funding, Binance announcements.
- No cache, no per-scan request accounting, no rate limit on `/api/scan`.
- Research runner: long-only simulator, no funding, no walk-forward, no baselines, no ablation.
- 45 tracked files; HANDOFF.md documented v5; `opencode.json` loads the Ponytail plugin (devDep).

Dependency action taken
- `next` 16.3.4 → 16.5.3 (critical advisory), `npm audit fix` (non-breaking).
- Residual: 3 dev-only advisories (vitest/tinypool critical, @vitest/mocker moderate). Fix requires vitest 5 → ERESOLVE against `@types/node ^20`. Deferred; not shipped to runtime.
