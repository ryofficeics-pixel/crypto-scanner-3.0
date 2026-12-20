# UI reference comparison

| Reference | License / activity | Deps / size | Value | Decision |
|---|---|---|---|---|
| openexch/trading-ui | Apache-2.0, small (6★) | React 19, Vite, lightweight-charts, WebSocket | Compact panels, market selector, drawer | Adapt layout ideas only. Reject order entry, order book, WebSocket |
| tradingview/lightweight-charts | Apache-2.0, 18k★, active | ~61 KB gz + fancy-canvas ~4 KB, no other deps | Real candles + volume, touch, autoSize, timeframes | **Adopted** 5.4.0, dynamic import in asset detail only; attribution via `attributionLogo` + Settings notice |
| shadcn dashboard blocks | Page shows no license | Radix + Tailwind | Cards → chart → table hierarchy | Pattern only; no shadcn/Radix added |
| salimi-my/shadcn-ui-sidebar | MIT, 1.8k★ | Next 14, Zustand, Radix | Grouped nav, mobile sheet | Pattern only (grouped sidebar + More menu); no Zustand |
| ccbikai/hyperliquid | Repo URL returned 404 | — | Not evaluated | None |

No code copied from any reference.

## Applied patterns
- Hierarchy status → priority cards → context → coverage (dashboard blocks).
- Grouped sidebar with secondary "More" group (sidebar ref); bottom bar on mobile instead of a drawer (fewer taps on Android).
- Chart with timeframe segmented control and volume pane (lightweight-charts docs).
- Compact rows for scanner; heavy cards only for actionable setups.

## Rejected
Wallet connect, order forms, leverage controls, live order book, WebSocket streaming, polling for "live" feel.
