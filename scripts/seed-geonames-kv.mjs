#!/usr/bin/env node
// Build & upload GeoNames cities5000 prefix buckets (CC BY 4.0) to Cloudflare WEATHER_KV.
// Usage:
//   node scripts/seed-geonames-kv.mjs --input-dir /path/to/geonames --out /tmp/cities-kv.json
//   npx wrangler kv bulk put --remote --binding WEATHER_KV /tmp/cities-kv.json

import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const inputDir = getArg("--input-dir", ".");
const outPath = getArg("--out", "/tmp/geonames-cities-kv.json");
const minPop = Number(getArg("--min-pop", "5000"));

function normalizeSearch(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ø/gi, "o")
    .replace(/ł/gi, "l")
    .replace(/đ/gi, "d")
    .replace(/ß/g, "ss")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function prefixKeyFor(norm) {
  const compact = norm.replace(/\s+/g, "");
  if (compact.length >= 2 && /^[a-z0-9]{2}/.test(compact)) {
    return compact.slice(0, 2);
  }
  return "_";
}

// 1. Load admin1 names (country.admin1 -> readable region name)
const admin1Map = new Map();
const admin1File = path.join(inputDir, "admin1CodesASCII.txt");
for (const line of fs.readFileSync(admin1File, "utf8").split("\n")) {
  if (!line) continue;
  const cols = line.split("\t");
  if (cols.length >= 2) {
    admin1Map.set(cols[0].trim(), cols[1].trim());
  }
}

// 2. Parse cities5000.txt (GeoNames TSV columns:
// 0:id, 1:name, 2:asciiname, 3:alternatenames, 4:lat, 5:lon, 6:fclass, 7:fcode,
// 8:country, 9:cc2, 10:admin1, 11:admin2, 12:admin3, 13:admin4, 14:pop, 15:elev, 16:dem, 17:tz)
const buckets = new Map();
const citiesFile = path.join(inputDir, "cities5000.txt");
let totalCities = 0;
let totalEntries = 0;

// Popular English exonyms where GeoNames primary name uses local spelling
const EXTRA_EXONYMS = {
  "München": "Munich",
  "Köln": "Cologne",
  "Nürnberg": "Nuremberg",
  "Wien": "Vienna",
  "Roma": "Rome",
  "Milano": "Milan",
  "Napoli": "Naples",
  "Firenze": "Florence",
  "Venezia": "Venice",
  "Torino": "Turin",
  "Genova": "Genoa",
  "Lisboa": "Lisbon",
  "Sevilla": "Seville",
  "Praha": "Prague",
  "Warszawa": "Warsaw",
  "Kraków": "Krakow",
  "København": "Copenhagen",
  "Göteborg": "Gothenburg",
  "Athína": "Athens",
  "Moskva": "Moscow",
  "Kyiv": "Kiev",
  "Zürich": "Zurich",
  "Genève": "Geneva",
  "Bruxelles": "Brussels",
  "Antwerpen": "Antwerp",
  "Den Haag": "The Hague",
  "Ciudad de México": "Mexico City",
  "New York City": "New York"
};

function addToBucket(prefix, tuple) {
  let arr = buckets.get(prefix);
  if (!arr) {
    arr = [];
    buckets.set(prefix, arr);
  }
  arr.push(tuple);
  totalEntries++;
}

for (const line of fs.readFileSync(citiesFile, "utf8").split("\n")) {
  if (!line) continue;
  const cols = line.split("\t");
  if (cols.length < 15) continue;

  const name = cols[1].trim();
  const asciiName = cols[2].trim();
  const lat = Number.parseFloat(cols[4]);
  const lon = Number.parseFloat(cols[5]);
  const country = cols[8].trim().toUpperCase();
  const admin1Code = cols[10].trim();
  const pop = Number.parseInt(cols[14], 10) || 0;

  if (!name || !country || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
  if (pop < minPop && !["PPLC", "PPLA"].includes(cols[7])) continue;

  // US uses 2-letter state code; non-US uses concise admin1 name
  const region = country === "US"
    ? admin1Code
    : (admin1Map.get(`${country}.${admin1Code}`) || "");

  // Compact tuple: [displayName, region, country, lat3, lon3, pop, optionalAltSearch]
  const displayName = EXTRA_EXONYMS[name] || name;
  const baseTuple = [
    displayName,
    region,
    country,
    Number(lat.toFixed(3)),
    Number(lon.toFixed(3)),
    pop
  ];

  const primaryNorm = normalizeSearch(displayName);
  const p1 = prefixKeyFor(primaryNorm);
  addToBucket(p1, baseTuple);

  // Also index original local name / ascii name if it hashes to a different 2-char prefix
  const altNorms = new Set([normalizeSearch(name), normalizeSearch(asciiName)]);
  altNorms.delete(primaryNorm);
  for (const alt of altNorms) {
    if (!alt) continue;
    const pAlt = prefixKeyFor(alt);
    if (pAlt !== p1) {
      addToBucket(pAlt, [...baseTuple, alt]);
    }
  }
  totalCities++;
}

// Sort each bucket by population descending and deduplicate identical displayName+region+country
const bulkEntries = [];
let maxBytes = 0;
let maxKey = "";
let totalBytes = 0;

for (const [prefix, list] of buckets.entries()) {
  list.sort((a, b) => b[5] - a[5]);
  const seen = new Set();
  const deduped = [];
  for (const item of list) {
    const key = `${item[0].toLowerCase()}|${item[1].toLowerCase()}|${item[2]}|${item[6] || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  const value = JSON.stringify(deduped);
  const bytes = Buffer.byteLength(value, "utf8");
  totalBytes += bytes;
  if (bytes > maxBytes) {
    maxBytes = bytes;
    maxKey = `city:${prefix}`;
  }
  bulkEntries.push({ key: `city:${prefix}`, value });
}

bulkEntries.sort((a, b) => a.key.localeCompare(b.key));
fs.writeFileSync(outPath, JSON.stringify(bulkEntries));

console.log(JSON.stringify({
  totalCities,
  totalEntries,
  kvKeys: bulkEntries.length,
  totalMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
  maxKey,
  maxBucketKB: Number((maxBytes / 1024).toFixed(1)),
  outPath
}));
