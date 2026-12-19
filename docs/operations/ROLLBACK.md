# Rollback

Known-good previous commit: `5e27758` (v5.0.0 signal engine, spot-only).

Vercel: Deployments → previous production deployment → Promote / "Instant Rollback".

Git (no force-push):
```
git revert --no-edit 0c849ed a3ff4c2 <later v6 commits>
git push
```
Triggers: scan 5xx rate > 10%, `durationMs` > 30 s, request budget exhaustion, wrong-direction signals on spot (must never be SHORT).
Data: stateless; nothing to migrate. Browser cache key changed to `crypto-scanner:v6:<market>:last-scan`, so v5 cached payloads are ignored, not misread.
