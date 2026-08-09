/*
 * DVD Scout — eBay AU pricing & listing backend
 * Zero external dependencies. Requires Node 18+ (built-in fetch).
 *
 * /api/active     — eBay Browse API: AU active listing count + cheapest landed cost.
 * /api/scout      — SerpApi-backed Mode A (scouting) research + buy/skip decision.
 * /api/list-price — SerpApi-backed Mode B (batch listing) pricing for one title.
 * /api/batch      — Mode B for a whole batch: priced rows + flagged list + CSV.
 *
 * Pricing rules, skip thresholds, and listing description templates are
 * transcribed from the dvd-scout skill (the "DVDs" project) into lib/pricing.js
 * — that file is the source of truth, not this comment.
 *
 * Setup:
 *   1. Get free eBay dev keys: https://developer.ebay.com  (Production keyset)
 *   2. Get a SerpApi key: https://serpapi.com  (used for eBay AU sold + active search)
 *   3. Create a local .env (never committed — see .gitignore) with:
 *        EBAY_CLIENT_ID=...
 *        EBAY_CLIENT_SECRET=...
 *        SERPAPI_KEY=...
 *   4. node server.js      → listens on http://localhost:8787
 *
 * In production (Render), set these as dashboard environment variables
 * instead of shipping a .env file — see render.yaml.
 *
 * Endpoint:
 *   GET /api/active?title=Mad+Max+Fury+Road
 *   → { title, activeCount, cheapestLanded, currency, sampled }
 */

const http = require("http");
const serpapi = require("./lib/serpapi");
const pricing = require("./lib/pricing");
const { buildCsv } = require("./lib/csv");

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

// ---------- SerpApi-backed research (Mode A / Mode B) ----------

async function scoutResearch(title) {
  const [activeRes, soldRes] = await Promise.all([
    serpapi.searchScoutActive(title),
    serpapi.searchScoutSold(title)
  ]);
  const active = pricing.filterNoise(serpapi.parseResults(activeRes).items);
  const sold = pricing.filterNoise(serpapi.parseResults(soldRes).items);
  const activeCount = serpapi.parseResults(activeRes).total;
  const soldCount = serpapi.parseResults(soldRes).total;
  const cheapestActiveLanded = active.length ? active[0].landed : null;
  const soldLandedList = sold.map(it => it.landed).filter(n => n != null);

  const { price, basis } = pricing.scoutSuggestedPrice({
    cheapestActiveLanded, soldLandedList, activeCount, soldCount
  });

  return {
    title,
    active: { count: activeCount, cheapestLanded: cheapestActiveLanded, sampled: active.length },
    sold: {
      count: soldCount,
      landedRange: soldLandedList.length
        ? [Math.min(...soldLandedList), Math.max(...soldLandedList)]
        : null,
      sampled: sold.length
    },
    suggestedPrice: price,
    priceBasis: basis
  };
}

async function listPriceResearch(title, condition) {
  const requireNew = /brand new/i.test(condition);
  const [activeRes, soldRes] = await Promise.all([
    serpapi.searchBatchActive(title),
    serpapi.searchBatchSold(title)
  ]);
  const active = pricing.filterNoise(serpapi.parseResults(activeRes).items, { requireNew });
  const sold = pricing.filterNoise(serpapi.parseResults(soldRes).items, { requireNew });
  const activeCount = serpapi.parseResults(activeRes).total;
  const soldCount = serpapi.parseResults(soldRes).total;
  const cheapestLanded = active.length ? active[0].landed : null;
  const listingsUnder380Count = active.filter(it => it.landed != null && it.landed < pricing.MIN_PRICE).length;
  const soldLandedList = sold.map(it => it.landed).filter(n => n != null);

  const result = pricing.classifyAndPrice({
    activeCount, soldCount, cheapestLanded, soldLandedList, listingsUnder380Count, condition
  });

  return {
    title,
    condition,
    active: { count: activeCount, cheapestLanded, under380Count: listingsUnder380Count, sampled: active.length },
    sold: { count: soldCount, sampled: sold.length },
    ...result,
    conditionTemplate: pricing.CONDITION_TEMPLATES[condition] || null
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > 5_000_000) req.destroy(new Error("body too large"));
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error("invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

// Runs async tasks with bounded concurrency (be polite to SerpApi's rate limit).
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const server = http.createServer(async (req, res) => {
  // CORS so the hosted PWA can call this backend
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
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

  if (u.pathname === "/api/scout") {
    const title = (u.searchParams.get("title") || "").trim();
    const threshold = parseFloat(u.searchParams.get("threshold") || "15");
    const purchasePrice = parseFloat(u.searchParams.get("purchasePrice") || "0");
    if (!title) { res.writeHead(400, {"Content-Type":"application/json"}); return res.end(JSON.stringify({error:"missing title"})); }
    try {
      const data = await scoutResearch(title);
      const decision = pricing.scoutBuyDecision(data.suggestedPrice, threshold, purchasePrice);
      res.writeHead(200, {"Content-Type":"application/json"});
      res.end(JSON.stringify({ ...data, threshold, purchasePrice, ...decision }));
    } catch (e) {
      res.writeHead(500, {"Content-Type":"application/json"});
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }

  if (u.pathname === "/api/list-price") {
    const title = (u.searchParams.get("title") || "").trim();
    const condition = (u.searchParams.get("condition") || "").trim();
    if (!title || !condition) {
      res.writeHead(400, {"Content-Type":"application/json"});
      return res.end(JSON.stringify({error:"missing title or condition"}));
    }
    if (!pricing.CONDITION_TEMPLATES[condition]) {
      res.writeHead(400, {"Content-Type":"application/json"});
      return res.end(JSON.stringify({error:`unknown condition "${condition}", expected one of: ${Object.keys(pricing.CONDITION_TEMPLATES).join(", ")}`}));
    }
    try {
      const data = await listPriceResearch(title, condition);
      res.writeHead(200, {"Content-Type":"application/json"});
      res.end(JSON.stringify(data));
    } catch (e) {
      res.writeHead(500, {"Content-Type":"application/json"});
      res.end(JSON.stringify({ error: String(e.message || e) }));
    }
    return;
  }

  if (u.pathname === "/api/batch" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const condition = (body.condition || "").trim();
      const items = Array.isArray(body.items) ? body.items : [];
      if (!condition || !pricing.CONDITION_TEMPLATES[condition]) {
        res.writeHead(400, {"Content-Type":"application/json"});
        return res.end(JSON.stringify({error:`missing/unknown condition, expected one of: ${Object.keys(pricing.CONDITION_TEMPLATES).join(", ")}`}));
      }
      if (!items.length) {
        res.writeHead(400, {"Content-Type":"application/json"});
        return res.end(JSON.stringify({error:"items must be a non-empty array"}));
      }

      const researched = await mapWithConcurrency(items, 3, async (item) => {
        try {
          const r = await listPriceResearch(item.title, condition);
          return { input: item, ...r };
        } catch (e) {
          return { input: item, title: item.title, condition, action: "flag", reason: `research error: ${e.message || e}` };
        }
      });

      const listed = researched.filter(r => r.action === "list");
      const flagged = researched
        .filter(r => r.action !== "list")
        .map(r => ({ title: r.title, reason: r.reason }));

      let csv = null, csvError = null;
      try {
        csv = buildCsv(listed.map(r => ({
          price: r.price,
          title: r.title,
          description: pricing.buildDescription(r.input.descriptionBody || "", condition),
          category: "617",
          photoUrl: r.input.imageUrl || "",
          format: r.input.format || "",
          movieTitle: r.title,
          genre: r.input.genre || "",
          director: r.input.director || "",
          actor: r.input.actor || "",
          studio: r.input.studio || "",
          rating: r.input.rating || "",
          regionCode: r.input.regionCode || "",
          discs: r.input.discs || ""
        })));
      } catch (e) {
        csvError = e.message || String(e);
      }

      res.writeHead(200, {"Content-Type":"application/json"});
      res.end(JSON.stringify({ listed, flagged, csv, csvError }));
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
  if (!CID || !CSEC) console.log("Set EBAY_CLIENT_ID and EBAY_CLIENT_SECRET before use (needed for /api/active).");
  if (!process.env.SERPAPI_KEY) console.log("Set SERPAPI_KEY before use (needed for /api/scout, /api/list-price, /api/batch).");
});
