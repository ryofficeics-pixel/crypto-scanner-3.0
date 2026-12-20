# UI design system (UI 5.0)

Source of truth: `app/globals.css` (tokens) and `components/scanner/ui.tsx` (primitives). No Tailwind utilities in components; no UI library.

## Tokens
| Token | Value | Use |
|---|---|---|
| `--bg` | #0a0e14 | page |
| `--surface` / `--surface-2` | #11161e / #171e29 | sections / cards, rows |
| `--line` | #243041 | borders (1px, no glow) |
| `--text` / `--muted` | #e8edf4 / #9aa6b8 | primary / secondary (AA on surfaces) |
| `--blue` | #5b9bff | action, navigation, focus |
| `--green` / `--red` | #34c48f / #f26b77 | positive / negative movement, LONG / SHORT |
| `--amber` | #e9b04a | warning, incomplete evidence, stale |
| gray (`--muted`) | — | neutral, unavailable |

Radius `--radius` (sections, cards, controls), 10px segmented, 4px tags. No gradients, glass or animation beyond 120ms disclosure transitions; `prefers-reduced-motion` disables them.

## Type
System sans stack; numbers `font-variant-numeric: tabular-nums`. Mono only for prices/scores in cards. Sizes: 11–12.5 labels/hints/tags, 13–14 body and section headings, 15 inputs and row symbols, 17 card symbol, 20 card price.

## Spacing
4px base: 4/8/12/16/24. Section padding 14; card padding 12; page gutter max(14px, safe-area).

## Breakpoints
- <600: single column, bottom nav, compact rows.
- ≥600: metrics auto-fill (min 150px).
- ≥768: two-column overview grid.
- ≥1024: sidebar nav replaces bottom nav; asset detail as centred dialog.

## Navigation
- Mobile: fixed bottom bar, 5 items (Overview, Opportunities, Scanner, Holdings, More), safe-area padding, `aria-current="page"`.
- Desktop: sidebar with primary + "More" group.
- Hash routes `#/<view>` and `#/<view>/asset/<market:symbol:exchange>`; back button closes asset detail.
- More: Research, Market context, Announcements, Diagnostics, Settings. Spot/Futures are the top-bar market selector (not duplicated).

## Components
| Component | File | Notes |
|---|---|---|
| Tag, MarketTag, DirectionTag, StatusTag, HoldingTag, SourceTag | `ui.tsx` | tone = colour semantics above; DirectionTag hidden for NEUTRAL |
| Segmented | `ui.tsx` | `aria-pressed`; market selector, timeframes, direction filter |
| Section, Metric, Notice, Skeleton | `ui.tsx` | Notice tones warn/neg/neutral; skeletons sized to final content (CLS) |
| OpportunityCard (+ TradePlan, EvidencePanel, DerivativesPanel) | `OpportunityCard.tsx` | collapsed: decision data; expanded: evidence; Missing never shown as value |
| Scanner rows | `Scanner.tsx` | compact `<button>` rows, 44px+ |
| AssetDetail | `AssetDetail.tsx` | native `<dialog>`; disclosures per section |
| PriceChart | `PriceChart.tsx` | lightweight-charts, lazy, created once, `autoSize` |
| Health | `health.ts` | ok/degraded/failed/loading; never ok on failed required source, error, stale, cached or offline |

## Interaction rules
Targets ≥44px; visible `:focus-visible` ring (blue 2px); no hover-only content; skip link first in tab order; score always labelled heuristic.
