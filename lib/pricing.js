/*
 * Trevor's DVD pricing rules, transcribed from the dvd-scout skill
 * (source of truth: the "DVDs" project instructions). Two independent
 * rule sets — do not mix them:
 *
 *   Mode A (scouting)      — Step 3 of the skill
 *   Mode B (batch listing) — Steps 3-4 + corrections of the skill
 */

"use strict";

const MIN_PRICE = 3.80;
const NOISE_RE = /\b(disc only|case only|no case|cover only|artwork only|you pick|your choice|choose your|pick your|multi[- ]buy)\b/i;

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Strip sponsored rows, disc-only/you-pick noise, and (optionally) anything
// not described as new/sealed. Assumes input is already eBay-sorted by
// price+postage ascending (_sop=15), so index 0 after filtering is cheapest landed.
function filterNoise(items, { requireNew = false } = {}) {
  return items.filter(it => {
    if (it.sponsored) return false;
    if (it.landed == null) return false;
    if (NOISE_RE.test(it.title)) return false;
    if (requireNew && !/new|sealed/i.test(`${it.title} ${it.condition}`)) return false;
    return true;
  });
}

// Round DOWN to the nearest $0.20, strictly below the input (exact multiples
// drop a full increment: 6.00 -> 5.80), floored at MIN_PRICE.
function undercutTo20c(amount) {
  const cents = Math.round(amount * 100);
  let flo = Math.floor(cents / 20) * 20;
  if (flo === cents) flo -= 20;
  return Math.max(flo, Math.round(MIN_PRICE * 100)) / 100;
}

// ---------- Mode A: scouting ----------

function scoutSuggestedPrice({ cheapestActiveLanded, soldLandedList, activeCount, soldCount }) {
  const supplyRatio = activeCount > 0 ? soldCount / activeCount : (soldCount > 0 ? Infinity : 0);
  if (soldLandedList.length && supplyRatio >= 0.5) {
    // Sold volume close to/matches active supply -> price toward the higher end of sold range.
    const sorted = [...soldLandedList].sort((a, b) => a - b);
    const idx = Math.min(Math.floor(sorted.length * 0.75), sorted.length - 1);
    const target = Math.max(MIN_PRICE, sorted[idx]);
    return { price: Math.round(target * 20) / 20, basis: "sold-high-range" };
  }
  if (cheapestActiveLanded != null) {
    return { price: undercutTo20c(cheapestActiveLanded), basis: "undercut-cheapest-active" };
  }
  return { price: MIN_PRICE, basis: "no-data-fallback" };
}

function scoutBuyDecision(suggestedPrice, threshold, purchasePrice = 0) {
  return { buy: suggestedPrice - purchasePrice >= threshold, margin: suggestedPrice - purchasePrice };
}

// ---------- Mode B: batch listing ----------

// Standard-scenario undercut, with the 1-2-outlier exception: if only 1-2
// active listings land under $3.80, they're noise — list at the floor
// instead of undercutting off them.
function priceStandard(cheapestLanded, listingsUnder380Count) {
  if (listingsUnder380Count >= 1 && listingsUnder380Count <= 2) return MIN_PRICE;
  return undercutTo20c(cheapestLanded);
}

// Mid-range: median of sold landed -> round to nearest $1 -> undercut $0.20 down.
function priceMidRange(soldLandedList) {
  const med = median(soldLandedList);
  if (med == null) return null;
  return undercutTo20c(Math.round(med));
}

function skipThresholdFor(condition) {
  if (/brand new/i.test(condition)) return Infinity;
  if (/very good|like new/i.test(condition)) return 6;
  return 4; // Acceptable / Good
}

// activeCount/soldCount should be SerpApi's total_results (skill correction 4:
// 200+ active is "saturated", no need for an exact count beyond that).
function classifyAndPrice({ activeCount, soldCount, cheapestLanded, soldLandedList, listingsUnder380Count, condition }) {
  const sellThroughPct = activeCount > 0 ? (soldCount / activeCount) * 100 : (soldCount > 0 ? 100 : 0);

  if (soldCount === 0) {
    return { action: "flag", reason: "0% sell-through (no sold data). Manual review needed.", sellThroughPct: 0 };
  }
  if (sellThroughPct >= 75) {
    return { action: "flag", reason: `${sellThroughPct.toFixed(0)}% sell-through — strong demand. Manual review.`, sellThroughPct };
  }
  if (sellThroughPct >= 50) {
    const price = priceMidRange(soldLandedList);
    return { action: "list", price, sellThroughPct, pricing: "mid-range" };
  }

  // < 50% sell-through: active-count skip rules apply.
  const skipThreshold = skipThresholdFor(condition);
  if (listingsUnder380Count >= skipThreshold) {
    return {
      action: "flag",
      reason: `${condition}, ${listingsUnder380Count} listings under $3.80. Not listed.`,
      sellThroughPct
    };
  }
  const price = priceStandard(cheapestLanded, listingsUnder380Count);
  return { action: "list", price, sellThroughPct, pricing: "standard" };
}

// ---------- Listing description templates (Step 5, verbatim) ----------

const CONDITION_TEMPLATES = {
  "Brand New": "This DVD is in pristine, unopened condition. Never played or handled. Free postage Australia-wide. If you have any issues or concerns, please contact me first before leaving feedback so we can sort it out together.",
  "Like New": "This DVD is in like new condition with minimal signs of use. The case and disc are in excellent shape. Free postage Australia-wide. If you have any concerns, please get in touch with me first before leaving feedback so we can resolve any issues together.",
  "Very Good": "This DVD is in very good condition with light wear. May have minimal light scratches or scuff marks on the disc or case. Plays perfectly. Free postage Australia-wide. If you have any issues, please contact me first before leaving feedback so we can work it out together.",
  "Good": "This DVD is in good condition with visible wear. May have scratches or scuff marks on the disc or case. Plays without issues. Free postage Australia-wide. If you have any concerns, please contact me first before leaving feedback so we can resolve things together.",
  "Acceptable": "This DVD is in acceptable condition with heavy wear. May have significant scratches or scuff marks on the disc or case. Plays without issues. Free postage Australia-wide. If you have any concerns, please contact me first before leaving feedback so we can resolve things together."
};

function buildDescription(bodyText, condition) {
  const template = CONDITION_TEMPLATES[condition];
  if (!template) throw new Error(`Unknown condition: ${condition}`);
  return [bodyText, template].filter(Boolean).join(" ");
}

module.exports = {
  MIN_PRICE,
  filterNoise,
  undercutTo20c,
  scoutSuggestedPrice,
  scoutBuyDecision,
  priceStandard,
  priceMidRange,
  skipThresholdFor,
  classifyAndPrice,
  CONDITION_TEMPLATES,
  buildDescription
};
