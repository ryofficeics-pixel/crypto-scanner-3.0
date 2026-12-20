# Android real-device test (manual)

Status: **not yet run.** UI 5.0 has only been verified in Chromium emulation (`docs/MOBILE_UX_TEST_REPORT.md`).

Device: Android phone, Chrome (latest). URL: https://crypto-scanner-3-0.vercel.app
Record: phone model, Android version, Chrome version, network (Wi-Fi/4G), date.

Mark each ✅ / ❌ (+ note or screenshot).

## Layout
1. Portrait: no sideways scroll on any view (Overview, Opportunities, Scanner, Holdings, More → each section).
2. Bottom nav sits above the system gesture bar / 3-button bar; nothing hidden behind it at page end.
3. Rotate to landscape and back: no overflow, chart resizes.
4. Chrome Settings → Accessibility → text scaling 150%: still readable, no overlap.
5. Notch/cutout phones: top bar not clipped.

## Interaction
6. Every button/tab easy to tap with a thumb; no mis-taps on Spot/Futures/Combined.
7. Market switch: correct results; selection survives app close/reopen.
8. Scanner: search keyboard doesn't cover results; filters + reset work.
9. Card "Evidence" expands/collapses; "Details" opens asset detail.
10. Asset detail: chart pinch-zoom/drag works without scrolling the page; 15m/1h/4h switch.
11. Android **back button/gesture** closes asset detail (does not leave the app).
12. Market structure section opens; pools/pivots readable.
13. Holdings: ZEREBRO and EVAA cards + 4h structure present.

## States
14. Airplane mode → reload: offline notice, last scan shown as cached/stale (never "OK").
15. Back online → Scan: recovers.
16. Leave tab in background > 10 min, return: stale warning shown until rescanned.

## Performance (feel)
17. First load on 4G: time until opportunities appear (seconds).
18. Scrolling smooth; opening asset detail/chart < ~1 s after data.
19. Optional (USB + desktop Chrome `chrome://inspect`): Lighthouse mobile run, record LCP, CLS, TBT.

## Safety
20. No wallet, login, order or leverage controls anywhere.
