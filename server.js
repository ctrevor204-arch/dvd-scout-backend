/*
 * DVD Scout — eBay Browse API backend (v2 auto-pricing)
 * Zero external dependencies. Requires Node 18+ (built-in fetch).
 *
 * Returns AU ACTIVE listing count + cheapest LANDED cost (item + postage) for a title.
 * Sold data is intentionally NOT here — eBay has no public sold-listings API; keep
 * reading sold from your logged-in eBay app via the app's tap-through links.
 *
 * Setup:
 *   1. Get free eBay dev keys: https://developer.ebay.com  (Production keyset)
 *   2. Set env vars EBAY_CLIENT_ID and EBAY_CLIENT_SECRET (or edit .env)
 *   3. node server.js      → listens on http://localhost:8787
 *
 * Endpoint:
 *   GET /api/active?title=Mad+Max+Fury+Road
 *   → { title, activeCount, cheapestLanded, currency, sampled }
 */

const http = require("http");

const PORT = process.env.PORT || 8787;
const CLIENT_ID = process.env.EBAY_CLIENT_ID || "";
const CLIENT_SECRET = process.env.EBAY_CLIENT_SECRET || "";
const MARKETPLACE = "EBAY_AU";

// naive .env loader (no dependency)
try {
  require("fs").readFileSync(".env", "utf8").split("\n").forEach(line => {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  });
} catch (e) {}

const CID = process.env.EBAY_CLIENT_ID || CLIENT_ID;
const CSEC = process.env.EBAY_CLIENT_SECRET || CLIENT_SECRET;

let tokenCache = { token: null, exp: 0 };

async function getToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  if (!CID || !CSEC) throw new Error("Missing EBAY_CLIENT_ID / EBAY_CLIENT_SECRET");
  const basic = Buffer.from(`${CID}:${CSEC}`).toString("base64");
  const res = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: {
      "Authorization": `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials&scope=" +
          encodeURIComponent("https://api.ebay.com/oauth/api_scope")
  });
  if (!res.ok) throw new Error("Token request failed: " + res.status + " " + await res.text());
  const j = await res.json();
  tokenCache = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return tokenCache.token;
}

async function activeForTitle(title) {
  const token = await getToken();
  const q = encodeURIComponent(title + " dvd");
  // AU-located items, sort by price ascending, sample up to 50
  const url = `https://api.ebay.com/buy/browse/v1/item_summary/search` +
    `?q=${q}&limit=50&sort=price` +
    `&filter=${encodeURIComponent("itemLocationCountry:AU,buyingOptions:{FIXED_PRICE}")}`;
  const res = await fetch(url, {
    headers: {
      "Authorization": `Bearer ${token}`,
      "X-EBAY-C-MARKETPLACE-ID": MARKETPLACE,
      "X-EBAY-C-ENDUSERCTX": "contextualLocation=country=AU,zip=2000"
    }
  });
  if (!res.ok) throw new Error("Search failed: " + res.status + " " + await res.text());
  const j = await res.json();
  const items = j.itemSummaries || [];
  let cheapest = null, currency = "AUD";
  for (const it of items) {
    const price = it.price && parseFloat(it.price.value);
    if (isNaN(price)) continue;
    let ship = 0;
    const opt = (it.shippingOptions || [])[0];
    if (opt && opt.shippingCost) ship = parseFloat(opt.shippingCost.value) || 0;
    const landed = price + ship;
    if (cheapest == null || landed < cheapest) { cheapest = landed; currency = it.price.currency || "AUD"; }
  }
  return {
    title,
    activeCount: j.total != null ? j.total : items.length,
    cheapestLanded: cheapest != null ? Math.round(cheapest * 100) / 100 : null,
    currency,
    sampled: items.length
  };
}

const server = http.createServer(async (req, res) => {
  // CORS so the hosted PWA can call this backend
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  const u = new URL(req.url, `http://localhost:${PORT}`);
  if (u.pathname === "/api/active") {
    const title = (u.searchParams.get("title") || "").trim();
    if (!title) { res.writeHead(400, {"Content-Type":"application/json"}); return res.end(JSON.stringify({error:"missing title"})); }
    try {
      const data = await activeForTitle(title);
      res.writeHead(200, {"Content-Type":"application/json"});
      res.end(JSON.stringify(data));
    } catch (e) {
      res.writeHead(500, {"Content-Type":"application/json"});
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }
  if (u.pathname === "/health") { res.writeHead(200); return res.end("ok"); }
  res.writeHead(404); res.end("not found");
});

server.listen(PORT, () => {
  console.log(`DVD Scout backend on http://localhost:${PORT}`);
  if (!CID || !CSEC) console.log("Set EBAY_CLIENT_ID and EBAY_CLIENT_SECRET before use.");
});
