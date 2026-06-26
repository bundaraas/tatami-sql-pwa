# Tatami SQL

A gamified SQL dojo — grapple your way from white to black belt by solving real
`SELECT` challenges against a tiny in-browser SQL engine. Dark, dojo-themed UI.

Installable as a **Progressive Web App**: works offline after the first load and
saves your progress (XP, solved challenges, belt position, briefings seen) locally.

## Run locally

It's a static site — serve the folder with any static server (a service worker is
used, so open it over `http://localhost`, **not** `file://`):

```bash
python -m http.server 8000
# then open http://localhost:8000/
```

## Install on your phone

- **iOS (Safari):** open the site → Share button → **Add to Home Screen**.
- **Android (Chrome):** open the site → menu (⋮) → **Install app** / **Add to Home Screen**.

## Project layout

```
index.html        the app (UI, mini SQL engine, game logic, persistence)
manifest.json     PWA manifest
sw.js             service worker (offline app-shell cache)
icons/            app icons (192/512 + maskable, SVG source, apple-touch, favicon)
```
