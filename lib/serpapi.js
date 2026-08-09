/*
 * SerpApi eBay-search client.
 *
 * Automates the manual eBay AU research steps from the dvd-scout skill
 * (Claude-in-Chrome, logged-in session) by hitting SerpApi's eBay engine,
 * which scrapes the same public ebay.com.au search-results pages and
 * forwards eBay's own query params (_nkw, _sop, LH_*, _cat) untouched.
 *
 * Query params below are copied verbatim from the skill's URL patterns —
 * Mode A (scouting) and Mode B (batch listing) intentionally differ.
 */

"use strict";

const SERPAPI_BASE = "https://serpapi.com/search.json";

function apiKey() {
  const key = process.env.SERPAPI_KEY;
  if (!key) throw new Error("Missing SERPAPI_KEY");
  return key;
}

async function serpApiSearch(params) {
  const qs = new URLSearchParams({
    engine: "ebay",
    ebay_domain: "ebay.com.au",
    ...params,
    api_key: apiKey()
  });
  const res = await fetch(`${SERPAPI_BASE}?${qs.toString()}`);
  if (!res.ok) throw new Error(`SerpApi request failed: ${res.status} ${await res.text()}`);
  return res.json();
}

// Mode A (scouting) — skill Step 2, no category filter, no LH_BIN.
function searchScoutActive(title) {
  return serpApiSearch({ _nkw: `${title} dvd`, _sop: "15", LH_PrefLoc: "1" });
}
function searchScoutSold(title) {
  return serpApiSearch({ _nkw: `${title} dvd`, LH_Sold: "1", LH_Complete: "1", _sop: "15" });
}

// Mode B (batch listing) — skill Step 2 + corrections 1-2 (LH_BIN on both,
// LH_PrefLoc on sold too), category 617 = DVDs & Movies.
function searchBatchActive(title) {
  return serpApiSearch({
    _nkw: `${title} DVD`, _sop: "15", LH_PrefLoc: "1", LH_BIN: "1", _cat: "617"
  });
}
function searchBatchSold(title) {
  return serpApiSearch({
    _nkw: `${title} DVD`, LH_Sold: "1", LH_Complete: "1", _sop: "15",
    LH_PrefLoc: "1", LH_BIN: "1", _cat: "617"
  });
}

// Normalize a SerpApi organic_results entry into { title, landed, condition, sponsored }.
function parseListing(item) {
  const rawPrice = item.price && (
    typeof item.price.extracted === "number"
      ? item.price.extracted
      : parseFloat(String(item.price.raw || "").replace(/[^0-9.]/g, ""))
  );
  const price = Number.isFinite(rawPrice) ? rawPrice : null;

  const shippingRaw = item.shipping || item.shipping_info || "";
  let shippingCost = 0;
  if (shippingRaw && !/free/i.test(shippingRaw)) {
    const m = String(shippingRaw).match(/([0-9]+(?:\.[0-9]{1,2})?)/);
    shippingCost = m ? parseFloat(m[1]) : 0;
  }

  return {
    title: item.title || "",
    condition: item.condition || "",
    sponsored: !!item.sponsored,
    price,
    shippingCost,
    landed: price != null ? Math.round((price + shippingCost) * 100) / 100 : null,
    link: item.link || ""
  };
}

function parseResults(serpApiResponse) {
  const items = (serpApiResponse.organic_results || []).map(parseListing);
  const total = serpApiResponse.search_information &&
    typeof serpApiResponse.search_information.total_results === "number"
    ? serpApiResponse.search_information.total_results
    : items.length;
  return { items, total };
}

module.exports = {
  searchScoutActive,
  searchScoutSold,
  searchBatchActive,
  searchBatchSold,
  parseResults
};
