/*
 * eBay AU File Exchange CSV builder (skill Step 6).
 *
 * The skill says to keep the File Exchange template's #INFO header rows and
 * column names verbatim — those are specific to Trevor's actual eBay
 * business-policy setup and this repo has never seen that real file, so we
 * refuse to fabricate them. Drop your real template (downloaded from eBay
 * Seller Hub > File Exchange) at templates/ebay-file-exchange-template.csv
 * and this builder will read its header row and fill matching columns.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const TEMPLATE_PATH = path.join(__dirname, "..", "templates", "ebay-file-exchange-template.csv");

// Maps our row field names -> case-insensitive header-name fragments to match
// against the real template's column headers.
const FIELD_TO_HEADER_HINTS = {
  price: ["price", "startprice"],
  title: ["title"],
  description: ["description"],
  category: ["category"],
  photoUrl: ["photo", "picurl"],
  format: ["c:format"],
  movieTitle: ["c:movie/tv title", "c:movie", "c:title"],
  genre: ["c:genre"],
  director: ["c:director"],
  actor: ["c:actor"],
  studio: ["c:studio"],
  rating: ["c:rating"],
  regionCode: ["c:region"],
  discs: ["c:number of discs", "c:discs"]
};

function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function loadTemplate() {
  if (!fs.existsSync(TEMPLATE_PATH)) {
    throw new Error(
      `No eBay File Exchange template found at templates/ebay-file-exchange-template.csv. ` +
      `Download your real template from eBay Seller Hub > File Exchange and drop it there ` +
      `(keep its #INFO rows and header row verbatim) — this builder will not guess your columns.`
    );
  }
  const raw = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const lines = raw.split(/\r?\n/);
  const headerIdx = lines.findIndex(l => !l.startsWith("#INFO") && l.trim() !== "");
  if (headerIdx === -1) throw new Error("Template has no header row.");
  const infoRows = lines.slice(0, headerIdx);
  const headers = lines[headerIdx].split(",").map(h => h.replace(/^"|"$/g, "").trim());
  return { infoRows, headers };
}

function matchColumn(headers, field) {
  const hints = FIELD_TO_HEADER_HINTS[field] || [];
  const lower = headers.map(h => h.toLowerCase());
  for (const hint of hints) {
    const idx = lower.findIndex(h => h.includes(hint));
    if (idx !== -1) return idx;
  }
  return -1;
}

// rows: [{ price, title, description, category, photoUrl, format, movieTitle,
//          genre, director, actor, studio, rating, regionCode, discs }]
function buildCsv(rows) {
  const { infoRows, headers } = loadTemplate();
  const columnFor = {};
  for (const field of Object.keys(FIELD_TO_HEADER_HINTS)) {
    columnFor[field] = matchColumn(headers, field);
  }

  const dataLines = rows.map(row => {
    const cells = new Array(headers.length).fill("");
    for (const [field, idx] of Object.entries(columnFor)) {
      if (idx !== -1 && row[field] != null && row[field] !== "") cells[idx] = row[field];
    }
    return cells.map(csvEscape).join(",");
  });

  return [...infoRows, headers.map(csvEscape).join(","), ...dataLines].join("\n");
}

module.exports = { buildCsv, TEMPLATE_PATH };
