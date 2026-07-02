# Tatami SQL

A gamified SQL dojo — grapple your way from white to black belt by solving real
`SELECT` challenges against a tiny in-browser SQL engine. Dark, dojo-themed UI.

Installable as a **Progressive Web App**: works offline after the first load and
saves your progress (XP, solved challenges, belt position, briefings seen, plus
stats/streak/history) locally.

Wrapped in a persistent navigation shell: **Dashboard, Belt Map, Practice by Topic,
Exercise Library, Sandbox, Stats/History, Settings** (mobile bottom-nav / desktop
sidebar).

## Icons

Belt/knot badges are custom inline SVG, parameterized per belt colour. All other
icons (nav + topics) are [Lucide](https://lucide.dev) icons, sourced from the `lucide`
npm package and inlined into `index.html` at build time so the app stays a single
offline file:

```bash
npm install                 # once
npm run build:icons         # re-run after changing the icon list in tools/build-icons.mjs
```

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
