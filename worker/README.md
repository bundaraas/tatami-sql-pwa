# Tatami SQL — reveal-answer Worker (Phase 4)

A tiny Cloudflare Worker that powers the **personalized AI "Show & explain"** on
Black-belt-and-above exercises. The browser sends the exercise, the correct SQL,
the learner's submitted SQL, the schema, and sample result rows; the Worker calls
the Claude API (`claude-sonnet-5`) and returns a short, personalized explanation.

**The Anthropic API key never touches the browser** — it lives server-side as a
Worker secret. Everything below the Black belt keeps its existing on-device
explanation and makes no API calls.

---

## Prerequisites

- A [Cloudflare account](https://dash.cloudflare.com/sign-up) (free tier is fine).
- `wrangler` CLI: `npm install -g wrangler` (or `npx wrangler …`).
- An Anthropic Console account with credits and an API key (you already have this).

Log in once:

```sh
wrangler login
```

## 1. Create the rate-limit KV namespace

The Worker enforces a per-IP daily cap so costs stay bounded even if the app is
shared. Create the namespace and copy the printed `id` into `wrangler.toml`
(replace `REPLACE_WITH_KV_NAMESPACE_ID`):

```sh
cd worker
wrangler kv namespace create RATE_LIMIT
```

## 2. Store your Anthropic API key as a secret

This is the important part — the key is **only** ever a Worker secret, never in a
file, never committed, never sent to the client. Run this and paste your key when
prompted:

```sh
wrangler secret put ANTHROPIC_API_KEY
```

## 3. Deploy

```sh
wrangler deploy
```

Wrangler prints the Worker URL, e.g. `https://tatami-sql-reveal.<you>.workers.dev`.

## 4. Point the frontend at it

Open `../index.html`, find the `REVEAL_ENDPOINT` constant near the top of the app
script, and paste your Worker URL:

```js
const REVEAL_ENDPOINT = (function () {
  try { var s = localStorage.getItem('tatami.revealEndpoint'); if (s) return s; } catch (e) {}
  return 'https://tatami-sql-reveal.<you>.workers.dev';   // <- your URL
})();
```

Or, without editing the file, set it from the browser console once:

```js
localStorage.setItem('tatami.revealEndpoint', 'https://tatami-sql-reveal.<you>.workers.dev');
```

That's it. Solve (or fail) a Black-belt exercise, hit **"Stuck? Show & explain"**,
and the coaching text is generated live for your specific query.

---

## Configuration

| Setting | Where | Default | Notes |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | `wrangler secret put` | — | **Secret.** Never in a file. |
| `RATE_LIMIT` | KV namespace in `wrangler.toml` | — | Per-IP daily counter. |
| `ALLOWED_ORIGIN` | `[vars]` in `wrangler.toml` | `*` | Set to your Pages origin (e.g. `https://bundaraas.github.io`) to lock down CORS. |
| `DAILY_CAP` | `src/worker.js` | `25` | Reveals per IP per UTC day. Keep in sync with `REVEAL_DAILY_CAP` in `index.html`. |
| `MODEL` | `src/worker.js` | `claude-sonnet-5` | |

## Cost

At `claude-sonnet-5` pricing with `max_tokens: 1024` and thinking disabled, each
reveal is well under **$0.01**. The daily per-IP cap is the backstop against
open-ended cost if the app is ever shared more widely.

## Local testing

```sh
wrangler dev            # runs the Worker locally on http://localhost:8787
```

Point `localStorage.tatami.revealEndpoint` at the local URL to try it end to end.
`wrangler dev` uses a local KV shim, so the rate-limit counter works there too.
