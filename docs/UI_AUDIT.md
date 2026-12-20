# UI audit (baseline: UI 4.2, commit 6d6eed6)

Method: code read of `app/page.tsx` (single ~1.9k-line client component), `app/globals.css`; Playwright measurement (`scripts/ui-measure.ts before`) at 9 viewports on synthetic fixtures; screenshots `docs/ui/screenshots/before-360.png`, `before-1440.png`.

## Strengths (kept)
- No horizontal overflow at 320–1440.
- Honest copy: score ≠ probability, backtest disclaimer, missing evidence shown as missing.
- Market selector already mapped to `market=spot|futures|combined`; spot never showed SHORT.
- Fail-closed health banner; cached last scan; abortable requests.
- Extreme panel failed closed per holding.

## Problems by severity
| Sev | Problem | Evidence |
|---|---|---|
| P0 | Large layout shift on mobile | CLS 0.79 (320), 0.56 (360), 0.64 (375); content reflowed when scan arrived |
| P0 | First mobile screen showed no opportunities | Extreme panel occupied the first viewport; opportunities below ~2 screens |
| P1 | Single ~11k px page on mobile, no navigation | scrollHeight 9.4k–11.6k px; no bottom nav, no sections to jump to |
| P1 | No asset detail and no chart | Plan, evidence, diagnostics only inline in heavy cards |
| P1 | Research results text-only and scattered | Backtest metrics (sample, costs, DD, fill rate) not in UI |
| P2 | Heavy cards everywhere (900 DOM nodes) | Scanner list rendered full cards per symbol |
| P2 | Filters crowded on narrow widths | All selects visible at once |
| P2 | Raw enum text in UI (`GATE_ONLY`, `WAIT_FOR_CONFIRMATION`) | Card flags |
| P3 | Duplicate tags (WATCH twice on neutral) | Card header |
| P3 | Monospace on text metrics, inconsistent number alignment | Metric blocks |

## Missing states (baseline)
Offline distinct from error: absent. Optional-source degradation: banner only. Chart failure: n/a (no chart). Asset not in scan: n/a.

## Not a UI problem (out of scope, unchanged)
Negative backtests; LSR setup concentration; Binance USD-M 451 outside hnd1.
