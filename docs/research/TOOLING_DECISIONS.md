# Tooling decisions

| Tool | Verified | Decision | Reason |
|---|---|---|---|
| Playwright (`@playwright/test` 1.63.0) | Yes | **Adopted** (dev-only) | E2E desktop + mobile on synthetic fixtures; matches preinstalled browsers; CI job added |
| Superpowers (obra/superpowers, MIT, 522986d) | Yes (cloned; also available as agent skills in session) | Used as process guidance only | Agent workflow skills; no runtime/dev dependency added |
| Ponytail (`@dietrichgebert/ponytail` 4.8.4, MIT) | Yes (existing devDep, loaded via `opencode.json`) | Kept unchanged | Pre-existing agent plugin; not runtime; removing it is not required |
| anti-slop (miqdadbadjuber/anti-slop, MIT, 37bbd15) | Yes (cloned) | Not installed | Agent rule pack / npx CLI; no build or runtime value for this app; avoids extra dependency |
| Vitest 5 | Attempted | Deferred | ERESOLVE vs `@types/node ^20`; residual dev-only advisories documented |
| lightweight-charts | Yes | Deferred | See REPOSITORY_BENCHMARK |
