# Rebus

A daily picture-idiom game — English rebus and Chinese 看图猜成语. One picture,
one idiom, six tries, Wordle-style colour feedback, and a shareable result grid
that gives nothing away. It runs entirely in the browser: no server, no account.
The same puzzle for everyone each day (Singapore time), progress in
`localStorage`, and a practice list for the whole set.

Published at `/making/rebus/` (unlisted, `noindex`). See `puzzles.md` for the
puzzle design, fairness checks, sources and licences.

## Files

- `index.html` — markup, theme and mobile-first layout.
- `app.js` — game state, daily/practice modes, board, keyboard, share, midnight
  rollover, and keeping the Chinese input visible above the on-screen keyboard.
- `rules.js` — normalisation, duplicate-aware feedback, the Singapore daily
  schedule, and the share grid. Environment-agnostic (browser + Node).
- `puzzles.js` — the ten puzzles; answers are base64-encoded (light obfuscation,
  not security).
- `render.js` — each puzzle drawn as Scalable Vector Graphics (SVG).
- `t2s.js` — traditional→simplified Chinese map derived from OpenCC (Apache-2.0).
- `verify.mjs` — Playwright checks (see below).

The Telegram bot (phase 2) reuses `rules.js`, `puzzles.js` and `render.js`.

## Run locally

Serve this folder with any static server, e.g. `npx serve projects-src/rebus`,
then open it. No build step.

## Test

```
npm run verify:rebus          # or: node projects-src/rebus/verify.mjs
SHOTS=/path/to/dir node projects-src/rebus/verify.mjs   # keep screenshots
```

Covers all ten puzzles with a right and a wrong answer, colour feedback, a
correct variant being all green, natural phrasings (verb forms, lead-ins, the
bare idiom), the physical keyboard, the share grid (no answer leaked), a losing
game, traditional Chinese, reload mid-game, midnight rollover, boot with
localStorage unavailable, 360/390/430 px widths, a short 360×640 phone with a
full board, landscape, and light/dark. These are Chromium emulations — **no real
iPhone is used**, and WhatsApp/Telegram in-app browsers are not opened on a
device.

## Build / deploy

The site workflow copies this folder to `public/making/rebus/` (see
`.github/workflows/hugo.yml`). The Hugo page `content/projects/rebus.md` is
`visibility: unlisted` + `noindex`, so it is reachable by link but kept off the
Making index, home, feed and sitemap.