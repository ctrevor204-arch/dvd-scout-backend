# DVD Scout backend

eBay AU pricing & listing backend. Zero external dependencies (Node 18+ built-in `fetch`).

Pricing rules, skip thresholds, undercut math, and listing description templates are
transcribed from Trevor's `dvd-scout` skill (the "DVDs" project) into `lib/pricing.js` —
that file is the single source of truth; keep it in sync if the project's rules change.

## Where the SerpApi key lives

**Never commit it, and never put it in the `dvd-scout-app` frontend repo** — that repo is a
public, keyless static PWA; any secret shipped there is public. The key belongs only here,
server-side:

- **Local development:** copy `.env.example` to `.env` and fill in `SERPAPI_KEY=...`. `.env`
  is gitignored (see `.gitignore`) — the server's naive `.env` loader reads it into
  `process.env` on startup.
- **Production (Render):** set it as a dashboard environment variable on the `dvd-scout-backend`
  service — Settings → Environment → Add Environment Variable. `render.yaml` declares
  `SERPAPI_KEY` with `sync: false`, which tells Render "this exists, prompt for the value,
  never store it in the blueprint/git."

Same pattern for `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET`.

## Setup

1. Free eBay dev keys (for `/api/active`): https://developer.ebay.com — Production keyset.
2. SerpApi key (for `/api/scout`, `/api/list-price`, `/api/batch`): https://serpapi.com/manage-api-key
3. `cp .env.example .env` and fill in the three values.
4. `node server.js` → listens on `http://localhost:8787`.

## Endpoints

### `GET /api/active?title=...`
Existing eBay Browse API lookup: AU active listing count + cheapest landed cost. No sold data
(eBay has no public sold-listings API for this).

### `GET /api/scout?title=...&threshold=15&purchasePrice=0`
Mode A (scouting) — automates skill Step 2-3. Researches AU active + sold via SerpApi, applies
Trevor's scouting pricing rule, returns a suggested price and buy/skip decision against `threshold`
(default AU$15 landed).

### `GET /api/list-price?title=...&condition=Very%20Good`
Mode B (batch listing) — automates skill Step 2-4 for one title. `condition` is one of
`Brand New`, `Like New`, `Very Good`, `Good`, `Acceptable`. Returns sell-through %, the
skip decision, suggested price, and the exact condition description template (skill Step 5).

### `POST /api/batch`
Mode B for a whole batch.

```json
{
  "condition": "Very Good",
  "items": [
    { "title": "Mad Max Fury Road", "imageUrl": "https://...", "format": "DVD",
      "genre": "Action", "director": "George Miller", "descriptionBody": "2015 Region 4 DVD, tested." }
  ]
}
```

Returns `{ listed, flagged, csv, csvError }`. `csv` is only populated once you've dropped your
real eBay File Exchange template at `templates/ebay-file-exchange-template.csv` — see
`templates/README.md`. Without it, `listed`/`flagged` are still returned so the pricing research
is usable on its own.

## Deploy

`render.yaml` — Render free web service, `node server.js`. Set `EBAY_CLIENT_ID`,
`EBAY_CLIENT_SECRET`, `SERPAPI_KEY` in the Render dashboard after first deploy.
