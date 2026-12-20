# Mobile UX test report (UI 5.0)

Fixtures are synthetic (`npm run e2e:fixtures`); E2E proves layout/semantics, not market correctness.

## Gates (2026-12-20)
- `npm run typecheck` pass
- `npm test` 119/119 pass (16 files; adds `tests/unit/ui-logic.test.ts`)
- `npm run build` pass
- `npm run e2e -- --trace off` 34/34 pass (17 tests × desktop/mobile projects, ~26 s)

## E2E coverage (`tests/e2e/dashboard.spec.ts`)
Overview; market selector + persistence; scanner search/filters/sort/reset; card expand + Missing evidence; spot never SHORT; required-source failure + retry; optional-source degradation; stale + partial; asset detail + chart + resize + close; chart failure (no synthetic candles); holdings (PINNED, Gate-only validation text, Unvalidated); research labels; Extreme fail-closed; bottom nav (mobile) / sidebar (desktop); keyboard focus + skip link; no execution/wallet UI; viewport matrix.

Viewport matrix: 320×700, 360×800, 375×812, 390×844, 412×915, 430×932, 768×1024, 1024×768, 1440×900 — every view: no horizontal overflow, bottom nav never covers last content, visible buttons ≥44px.

## Performance (`scripts/ui-measure.ts`, local `next start`, overview, fixtures)
| Viewport | Overflow px | CLS | DOM nodes | scrollHeight | FCP ms | Script KB | API calls |
|---|---|---|---|---|---|---|---|
| 320x700 | 0/0 | 0.793 → 0.010 | 900 → 201 | 11565 → 1459 | 72 → 64 | 470 → 509 | 2 → 2 |
| 360x800 | 0/0 | 0.561 → 0.014 | 900 → 201 | 10741 → 1412 | 32 → 44 | 470 → 509 | 2 → 2 |
| 375x812 | 0/0 | 0.637 → 0.011 | 900 → 201 | 10587 → 1388 | 32 → 44 | 470 → 509 | 2 → 2 |
| 390x844 | 0/0 | 0.470 → 0.024 | 900 → 201 | 10213 → 1388 | 36 → 40 | 470 → 509 | 2 → 2 |
| 412x915 | 0/0 | 0.435 → 0.028 | 900 → 201 | 9471 → 1388 | 56 → 44 | 470 → 509 | 2 → 2 |
| 430x932 | 0/0 | 0.381 → 0.061 | 900 → 201 | 9387 → 1388 | 32 → 40 | 470 → 509 | 2 → 2 |
| 768x1024 | 0/0 | 0.212 → 0.026 | 900 → 201 | 7369 → 1118 | 60 → 48 | 470 → 509 | 2 → 2 |
| 1024x768 | 0/0 | 0.145 → 0.019 | 900 → 201 | 7369 → 1180 | 48 → 52 | 470 → 509 | 2 → 2 |
| 1440x900 | 0/0 | 0.077 → 0.012 | 900 → 201 | 7369 → 1070 | 32 → 44 | 470 → 509 | 2 → 2 |

Notes
- DOM/scrollHeight drop partly because content moved into separate views; not a like-for-like page.
- Script +39 KB decoded (new views). lightweight-charts (~65 KB gz) loads only when asset detail opens.
- `/api/carry` and `/api/candles` are lazy (Research, asset detail). No polling added; auto-refresh stays opt-in, 5 min, visible tab only.
- FCP differences are within run-to-run noise.
- Raw: `docs/ui/measure-before.json`, `docs/ui/measure-after.json`.

## Screenshots (`docs/ui/screenshots/`, inspected)
mobile-overview, mobile-spot-opportunities, mobile-futures-opportunities, mobile-combined-scanner, mobile-holdings, mobile-research, mobile-asset-detail, mobile-320-overview, desktop-overview, desktop-scanner, desktop-asset-detail; before/after 360 and 1440.

## Known issues
- Synthetic candle fixture is not on the scan fixture's price scale, so plan lines sit off-chart in screenshots (real data unaffected).
- Market structure section can't show pivots/BOS/CHoCH/sweeps: the scan API doesn't expose them (engine change required).
- Holdings view shows data only for the selected market's scan.
- Not measured on a physical Android device; Chromium emulation only.

## Production check (2026-12-20, Pixel 7 emulation, live data)
Overview + asset detail load, 0 overflow, 0 console errors; `/api/candles` 200 (Binance USD-M, Gate spot), 400 on invalid symbol; `/api/carry`, `/api/scan` 200. Found and fixed: chart axis rounded sub-$1 prices to 2 decimals (now `pricePrecision`, unit-tested).
