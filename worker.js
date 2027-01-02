// Sunblock Cloudflare Worker — production 10k+ user edge router.
// Features: Cloudflare Tiered Workers Cache (request collapsing + native SWR/SIE),
// isolate single-flight coalescing, KV-write-disciplined L2 stale backup, 33,791 US Census
// ZIPs in KV, unified GMT NOAA tides, US NOAA/NWS fallback, /geo (request.cf), /api/*, /health.

import {
  buildTideModel,
  buildWeatherModel,
  convertMetricForecastToImperial,
  isUsCoordinates,
  isValidTimeZone,
  noaaStationToTimeZone,
  parseBoolOption,
  parseDays,
  parseMinAqi,
  parseMinUv,
  parseTideMode,
  sanitizeSingleLine
} from "./public/sunblock-engine.js";

import {
  buildTideIcs,
  buildWeatherIcs,
  normalizeNwsHourlyForecast
} from "./server-ics.js";

const WORKER_VERSION = "0.7.0";
const FETCH_TIMEOUT_MS = 7000;
const NWS_TIMEOUT_MS = 3500;

const CAL_TTL_SEC = 900;             // 15 min feed cache
const WEATHER_TTL_SEC = 1800;        // 30 min fresh L1 weather
const WEATHER_KV_WRITE_SEC = 7200;   // Write weather L2 KV at most once per 2h (cuts KV writes 4x)
const WEATHER_STALE_SEC = 21600;     // 6 hr global KV stale-if-error grace
const AQI_TTL_SEC = 2700;            // 45 min L1-only AQI (0 KV writes)
const NWS_ALERTS_TTL_SEC = 900;      // 15 min L1-only NWS alerts (0 KV writes)
const NWS_POINTS_TTL_SEC = 2592000;  // 30 day NWS gridpoints lookup
const TIDE_RESP_TTL_SEC = 900;       // 15 min tide feed when now=1 (3600s when now=0)
const TIDE_UPSTREAM_SEC = 14400;     // 4 hr unified GMT NOAA predictions
const TIDE_STALE_SEC = 86400;        // 24 hr NOAA stale grace (survives UTC midnight)
const GEO_TTL_SEC = 86400;           // 24 hr L1 geocode cache
const STATIONS_TTL_SEC = 604800;     // 7 day compacted NOAA station directory
const NEG_CACHE_SEC = 900;           // 15 min negative cache for invalid stations / geocodes
const OUTAGE_BACKOFF_SEC = 90;       // 90s L1 backoff when serving stale KV on upstream error

const CAL_CACHE_CONTROL = `public, max-age=${CAL_TTL_SEC}, stale-while-revalidate=3600, stale-if-error=${WEATHER_STALE_SEC}`;
const USER_AGENT = "SunblockApp/0.7 (+https://sunblock.app; cwm@cwmoriarty.com)";

// Isolate-local single-flight deduplicator storing plain resolved JSON data (never Response streams).
const inFlightJson = new Map();

function getDefaultCache() {
  return typeof caches !== "undefined" && caches.default ? caches.default : null;
}

function quantizedStampDate(bucketSec) {
  const bucketMs = bucketSec * 1000;
  return new Date(Math.floor(Date.now() / bucketMs) * bucketMs);
}

async function computeWeakEtag(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const b64 = btoa(String.fromCharCode(...new Uint8Array(digest).slice(0, 12)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `W/"${b64}"`;
}

// RFC 9110 §13.1.2 weak ETag comparison (handles clients that strip leading W/).
function etagMatches(ifNoneMatch, etag) {
  const inm = String(ifNoneMatch || "").trim();
  if (!inm || !etag) return false;
  if (inm === "*") return true;
  const norm = (s) => s.trim().replace(/^W\//i, "");
  const target = norm(etag);
  return inm.split(",").some((part) => norm(part) === target);
}

function securityHeaders(extra = {}) {
  return {
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "geolocation=(self), camera=(), microphone=(), payment=(), usb=()",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Robots-Tag": "noindex",
    ...extra
  };
}

function corsHeaders(extra = {}) {
  return securityHeaders({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "If-None-Match",
    "Access-Control-Expose-Headers": "ETag, X-Sunblock-Cache, X-Sunblock-Source, X-Sunblock-Data-Status",
    "Access-Control-Max-Age": "86400",
    ...extra
  });
}

function plainText(status, message, extraHeaders = {}) {
  return new Response(message, {
    status,
    headers: corsHeaders({ "Content-Type": "text/plain; charset=utf-8", ...extraHeaders })
  });
}

function jsonResp(status, data, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders({ "Content-Type": "application/json; charset=utf-8", ...extraHeaders })
  });
}

function safeWaitUntil(ctx, promise) {
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(Promise.resolve(promise).catch((err) => {
      console.error(JSON.stringify({ event: "bg_task_error", error: err instanceof Error ? err.message : String(err) }));
    }));
  }
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS, edgeCacheTtl = 0) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const fetchOpts = { ...options, signal: controller.signal };
    if (edgeCacheTtl > 0) {
      fetchOpts.cf = { cacheTtlByStatus: { "200-299": edgeCacheTtl, "404": 300, "429": 0, "500-599": 0 }, cacheEverything: true };
    }
    const res = await fetch(url, fetchOpts);
    if (!res.ok) {
      let detail = "";
      try {
        const snippet = (await res.text()).slice(0, 240);
        detail = snippet;
      } catch {
        res.body?.cancel?.();
      }
      const err = new Error(`Upstream HTTP ${res.status} ${res.statusText}${detail ? `: ${detail}` : ""}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function checkRateLimit(request, env, bucket) {
  if (!env?.API_LIMITER) return true;
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  try {
    const { success } = await env.API_LIMITER.limit({ key: `${bucket}:${ip}` });
    return success;
  } catch {
    return true;
  }
}

// 2-tier cache with single-flight coalescing, KV write discipline, negative caching, and outage backoff.
// Returns { data, tier, isStale, staleAgeMs }.
async function cachedJsonFetch(cacheKeyPath, ttlSec, env, ctx, fetcher, options = {}) {
  const {
    shouldCache = null,
    staleSec = 0,
    useKv = false,
    kvWriteIntervalSec = ttlSec,
    kvReadCacheTtl = 60,
    negativeCacheSec = 0
  } = options;

  const cache = getDefaultCache();
  const cacheReq = cache ? new Request(`https://cache.sunblock.app${cacheKeyPath}`) : null;
  const kv = useKv && env?.WEATHER_KV ? env.WEATHER_KV : null;
  const kvKey = `c:${cacheKeyPath}`;

  // L1 per-POP cache
  if (cache && cacheReq) {
    const hit = await cache.match(cacheReq);
    if (hit) {
      const wrapped = await hit.json();
      if (wrapped && wrapped.__sb === 1) {
        if (wrapped.neg) return { data: null, tier: "L1_NEG", isStale: false, staleAgeMs: 0 };
        const staleAgeMs = wrapped.stale ? Math.max(0, Date.now() - (wrapped.fetchedAt || Date.now())) : 0;
        return { data: wrapped.data, tier: wrapped.stale ? "L1_STALE" : "L1_HIT", isStale: Boolean(wrapped.stale), staleAgeMs };
      }
      return { data: wrapped, tier: "L1_HIT", isStale: false, staleAgeMs: 0 };
    }
  }

  // Coalesce concurrent misses within the same isolate
  if (inFlightJson.has(cacheKeyPath)) {
    return await inFlightJson.get(cacheKeyPath);
  }

  const run = (async () => {
    let staleData;
    let staleFetchedAt = 0;
    let lastKvWrittenAt = 0;

    if (kv) {
      try {
        const kvEntry = await kv.get(kvKey, { type: "json", cacheTtl: kvReadCacheTtl });
        if (kvEntry && Object.prototype.hasOwnProperty.call(kvEntry, "data")) {
          lastKvWrittenAt = kvEntry.writtenAt || kvEntry.fetchedAt || 0;
          if (kvEntry.freshUntil > Date.now()) {
            if (cache && cacheReq) {
              const remSec = Math.max(60, Math.floor((kvEntry.freshUntil - Date.now()) / 1000));
              safeWaitUntil(ctx, cache.put(cacheReq, new Response(JSON.stringify({ __sb: 1, data: kvEntry.data, fetchedAt: lastKvWrittenAt }), {
                headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${remSec}` }
              })));
            }
            return { data: kvEntry.data, tier: "KV_FRESH", isStale: false, staleAgeMs: 0 };
          }
          staleData = kvEntry.data;
          staleFetchedAt = kvEntry.fetchedAt || kvEntry.writtenAt || 0;
        }
      } catch (err) {
        console.error(JSON.stringify({ event: "kv_read_error", key: kvKey, error: err.message }));
      }
    }

    let data;
    try {
      data = await fetcher();
    } catch (err) {
      if (staleData !== undefined) {
        const staleAgeMs = staleFetchedAt > 0 ? Math.max(0, Date.now() - staleFetchedAt) : 0;
        console.error(JSON.stringify({ event: "serving_kv_stale", key: kvKey, staleAgeSec: Math.round(staleAgeMs / 1000), error: err.message }));
        // Backoff L1 write prevents outage stampede loop for 90 seconds
        if (cache && cacheReq) {
          safeWaitUntil(ctx, cache.put(cacheReq, new Response(JSON.stringify({ __sb: 1, stale: true, data: staleData, fetchedAt: staleFetchedAt }), {
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${OUTAGE_BACKOFF_SEC}` }
          })));
        }
        return { data: staleData, tier: "KV_STALE", isStale: true, staleAgeMs };
      }
      if (negativeCacheSec > 0 && (err.status === 400 || err.status === 404)) {
        if (cache && cacheReq) {
          safeWaitUntil(ctx, cache.put(cacheReq, new Response(JSON.stringify({ __sb: 1, neg: true }), {
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${negativeCacheSec}` }
          })));
        }
        return { data: null, tier: "ORIGIN_NEG", isStale: false, staleAgeMs: 0 };
      }
      throw err;
    }

    const now = Date.now();
    const okToCache = !shouldCache || shouldCache(data);
    if (okToCache) {
      if (cache && cacheReq) {
        safeWaitUntil(ctx, cache.put(cacheReq, new Response(JSON.stringify({ __sb: 1, data, fetchedAt: now }), {
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${ttlSec}` }
        })));
      }
      // Write KV only when interval elapsed (reduces KV writes 4x on weather & eliminates 1 write/s storms)
      if (kv && (now - lastKvWrittenAt >= kvWriteIntervalSec * 1000)) {
        const kvTtl = Math.max(60, ttlSec + staleSec);
        const jitterMs = Math.floor((Math.random() - 0.5) * ttlSec * 100); // ±5% jitter
        const envelope = JSON.stringify({ data, fetchedAt: now, writtenAt: now, freshUntil: now + ttlSec * 1000 + jitterMs });
        safeWaitUntil(ctx, kv.put(kvKey, envelope, { expirationTtl: kvTtl }));
      }
    } else if (negativeCacheSec > 0 && cache && cacheReq) {
      safeWaitUntil(ctx, cache.put(cacheReq, new Response(JSON.stringify({ __sb: 1, neg: true }), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${negativeCacheSec}` }
      })));
    }
    return { data, tier: "ORIGIN", isStale: false, staleAgeMs: 0 };
  })().finally(() => inFlightJson.delete(cacheKeyPath));

  inFlightJson.set(cacheKeyPath, run);
  return await run;
}

function openMeteoWeatherUrl(gridLat, gridLon, env) {
  const apiKey = env?.OPEN_METEO_API_KEY;
  const host = apiKey ? "https://customer-api.open-meteo.com" : "https://api.open-meteo.com";
  const keyPart = apiKey ? `&apikey=${encodeURIComponent(apiKey)}` : "";
  // Always request 14 days (1.0x Open-Meteo call weight; 10 hourly vars; precip totals derived from hourly).
  return `${host}/v1/forecast?latitude=${gridLat}&longitude=${gridLon}&forecast_days=14&current=temperature_2m,apparent_temperature,is_day,weather_code,wind_speed_10m&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,is_day,uv_index,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m&daily=sunrise,sunset&wind_speed_unit=kmh&precipitation_unit=mm&timezone=auto${keyPart}`;
}

function openMeteoAqiUrl(gridLat, gridLon, env) {
  const apiKey = env?.OPEN_METEO_API_KEY;
  const host = apiKey ? "https://customer-air-quality-api.open-meteo.com" : "https://air-quality-api.open-meteo.com";
  const keyPart = apiKey ? `&apikey=${encodeURIComponent(apiKey)}` : "";
  return `${host}/v1/air-quality?latitude=${gridLat}&longitude=${gridLon}&forecast_days=7&hourly=us_aqi,pm2_5&timezone=auto${keyPart}`;
}

// Public-domain US NOAA/NWS hourly forecast adapter (automatic fallback + opt-in commercial US mode).
async function fetchNwsMetricForecast(gridLat, gridLon, exactLat, exactLon, env, ctx) {
  const nwsHeaders = { "User-Agent": USER_AGENT, Accept: "application/geo+json" };
  const ptRes = await cachedJsonFetch(
    `/v1/nws-points/${gridLat},${gridLon}`,
    NWS_POINTS_TTL_SEC,
    env,
    ctx,
    async () => {
      try {
        const p = await fetchJsonWithTimeout(`https://api.weather.gov/points/${gridLat},${gridLon}`, { headers: nwsHeaders }, FETCH_TIMEOUT_MS);
        if (p?.properties?.forecastHourly) {
          return { hourlyUrl: p.properties.forecastHourly, timeZone: p.properties.timeZone || "America/New_York" };
        }
      } catch (err) {
        if (err.status !== 404) throw err;
      }
      // Coastal 0.1° rounding can snap offshore; retry once with exact 2-decimal coords
      if (exactLat !== gridLat || exactLon !== gridLon) {
        const p2 = await fetchJsonWithTimeout(`https://api.weather.gov/points/${exactLat},${exactLon}`, { headers: nwsHeaders }, FETCH_TIMEOUT_MS);
        if (p2?.properties?.forecastHourly) {
          return { hourlyUrl: p2.properties.forecastHourly, timeZone: p2.properties.timeZone || "America/New_York" };
        }
      }
      const err = new Error("NWS point unavailable");
      err.status = 404;
      throw err;
    },
    { useKv: true, kvReadCacheTtl: 86400, staleSec: NWS_POINTS_TTL_SEC, negativeCacheSec: GEO_TTL_SEC }
  );

  if (!ptRes.data?.hourlyUrl) {
    throw new Error("NWS point unavailable for coordinates");
  }

  const hourlyRes = await cachedJsonFetch(
    `/v1/nws-hourly/${gridLat},${gridLon}`,
    WEATHER_TTL_SEC,
    env,
    ctx,
    async () => {
      const fh = await fetchJsonWithTimeout(ptRes.data.hourlyUrl, { headers: nwsHeaders }, FETCH_TIMEOUT_MS);
      if (!Array.isArray(fh?.properties?.periods) || fh.properties.periods.length === 0) {
        throw new Error("Empty NWS hourly periods");
      }
      return fh.properties.periods;
    },
    { useKv: true, kvWriteIntervalSec: WEATHER_KV_WRITE_SEC, staleSec: WEATHER_STALE_SEC }
  );

  return {
    data: normalizeNwsHourlyForecast(hourlyRes.data, ptRes.data.timeZone, exactLat, exactLon),
    tier: hourlyRes.tier,
    isStale: hourlyRes.isStale,
    staleAgeMs: hourlyRes.staleAgeMs
  };
}

// Zero-upstream US Census ZCTA5 ZIP centroid lookup backed by 99 prefix buckets in WEATHER_KV + L1 cache.
async function lookupUsZipFromKv(zip, env, ctx) {
  if (!env?.WEATHER_KV || !/^\d{5}$/.test(zip)) return null;
  const prefix = zip.slice(0, 2);
  const cache = getDefaultCache();
  const cacheReq = cache ? new Request(`https://cache.sunblock.app/v1/zip-bucket/${prefix}`) : null;

  let bucket = null;
  if (cache && cacheReq) {
    const hit = await cache.match(cacheReq);
    if (hit) bucket = await hit.json();
  }
  if (!bucket) {
    try {
      bucket = await env.WEATHER_KV.get(`zip:${prefix}`, { type: "json", cacheTtl: 86400 });
      if (bucket && cache && cacheReq) {
        safeWaitUntil(ctx, cache.put(cacheReq, new Response(JSON.stringify(bucket), {
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${GEO_TTL_SEC}` }
        })));
      }
    } catch (err) {
      console.error(JSON.stringify({ event: "zip_kv_error", prefix, error: err.message }));
      return null;
    }
  }
  const pair = bucket?.[zip];
  if (Array.isArray(pair) && pair.length >= 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) {
    return { lat: pair[0], lon: pair[1] };
  }
  return null;
}

const US_STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado",
  CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho",
  IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi",
  MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma",
  OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington",
  WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia"
};

async function sha256HexShort(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Geocode city or US ZIP — L1 only for arbitrary text (0 KV writes, hashed keys, negative-cached).
async function geocodeAddress(input, env, ctx, limit = 1) {
  const query = sanitizeSingleLine(input, 80);
  if (!query) return null;

  if (/^\d{5}$/.test(query) && limit === 1) {
    const kvCoords = await lookupUsZipFromKv(query, env, ctx);
    if (kvCoords) return kvCoords;
  }

  const normKey = query.toLowerCase().replace(/\s+/g, " ");
  const keyHash = await sha256HexShort(`${normKey}|${limit}`);
  const res = await cachedJsonFetch(
    `/v1/geo/${keyHash}`,
    GEO_TTL_SEC,
    env,
    ctx,
    async () => {
      if (/^\d{5}$/.test(query)) {
        const kvCoords = await lookupUsZipFromKv(query, env, ctx);
        try {
          const zipData = await fetchJsonWithTimeout(`https://api.zippopotam.us/us/${query}`, {}, FETCH_TIMEOUT_MS, GEO_TTL_SEC);
          if (zipData.places && zipData.places.length > 0) {
            const list = zipData.places.map((p) => ({
              name: p["state abbreviation"] ? `${p["place name"]}, ${p["state abbreviation"]}` : p["place name"],
              subtitle: `ZIP ${query} · United States`,
              lat: Number.parseFloat(p.latitude),
              lon: Number.parseFloat(p.longitude),
              country: "US"
            })).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
            if (list.length > 0) return limit === 1 ? { lat: list[0].lat, lon: list[0].lon } : list;
          }
        } catch {
          if (kvCoords) {
            return limit === 1 ? kvCoords : [{ name: `ZIP ${query}`, subtitle: "United States", lat: kvCoords.lat, lon: kvCoords.lon, country: "US" }];
          }
        }
        if (kvCoords) {
          return limit === 1 ? kvCoords : [{ name: `ZIP ${query}`, subtitle: "United States", lat: kvCoords.lat, lon: kvCoords.lon, country: "US" }];
        }
      }

      // Normalize "Portland, ME" -> query "Portland" + state filter "Maine" (Open-Meteo rejects 2-letter abbr)
      let searchName = query;
      let stateFilter = "";
      const stateMatch = query.match(/^(.+?),\s*([A-Za-z]{2})$/);
      if (stateMatch) {
        const abbr = stateMatch[2].toUpperCase();
        if (US_STATE_NAMES[abbr]) {
          searchName = stateMatch[1].trim();
          stateFilter = US_STATE_NAMES[abbr].toLowerCase();
        }
      }

      const fetchCount = stateFilter ? 10 : Math.max(limit, 6);
      const omUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(searchName)}&count=${fetchCount}&language=en&format=json`;
      const omData = await fetchJsonWithTimeout(omUrl, {}, FETCH_TIMEOUT_MS, GEO_TTL_SEC);
      let items = Array.isArray(omData.results) ? omData.results : [];
      if (stateFilter && items.length > 0) {
        const filtered = items.filter((r) => String(r.country_code || "").toUpperCase() === "US" &&
          String(r.admin1 || "").toLowerCase() === stateFilter);
        if (filtered.length > 0) items = filtered;
      }

      if (items.length > 0) {
        if (limit === 1) {
          const lat = Number(items[0].latitude);
          const lon = Number(items[0].longitude);
          if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
        } else {
          return items.slice(0, limit).map((item) => {
            const country = (item.country_code || "US").toUpperCase();
            const abbr = country === "US"
              ? Object.entries(US_STATE_NAMES).find(([, full]) => full.toLowerCase() === String(item.admin1 || "").toLowerCase())?.[0] || ""
              : "";
            const shortName = abbr
              ? `${item.name}, ${abbr}`
              : (item.admin1 && item.admin1 !== item.name ? `${item.name}, ${item.admin1}` : `${item.name}, ${country}`);
            const subParts = [item.admin2, item.admin1, item.country].filter((p) => p && p !== item.name);
            return {
              name: shortName,
              subtitle: subParts.join(", "),
              lat: Number(item.latitude),
              lon: Number(item.longitude),
              country
            };
          }).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
        }
      }

      return null;
    },
    { useKv: false, shouldCache: (val) => val !== null, negativeCacheSec: NEG_CACHE_SEC }
  );
  return res.data;
}

async function resolveNoaaStationMeta(station, env, ctx) {
  const res = await cachedJsonFetch(
    `/v1/noaa-station/${encodeURIComponent(station)}`,
    STATIONS_TTL_SEC,
    env,
    ctx,
    async () => {
      const data = await fetchJsonWithTimeout(
        `https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/${encodeURIComponent(station)}.json`,
        { headers: { "User-Agent": USER_AGENT } },
        FETCH_TIMEOUT_MS,
        GEO_TTL_SEC
      );
      const info = Array.isArray(data.stations) && data.stations[0] ? data.stations[0] : null;
      if (!info) {
        const err = new Error("Station not found");
        err.status = 404;
        throw err;
      }
      const name = sanitizeSingleLine(`${info.name}${info.state ? `, ${info.state}` : ""}`);
      const timezone = noaaStationToTimeZone(info.state, info.timezonecorr);
      return { ok: true, name, timezone };
    },
    { useKv: true, kvReadCacheTtl: 86400, staleSec: STATIONS_TTL_SEC, negativeCacheSec: NEG_CACHE_SEC }
  );
  return res.data || { ok: false, name: "", timezone: "America/New_York" };
}

// Unified 20-day GMT metric NOAA predictions keyed ONLY by station ID (survives UTC midnight & serves ft/m).
async function fetchUnifiedNoaaPredictions(station, env, ctx) {
  return cachedJsonFetch(
    `/v2/noaa-tide-gmt/${encodeURIComponent(station)}`,
    TIDE_UPSTREAM_SEC,
    env,
    ctx,
    async () => {
      const beginDate = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
      const endDate = new Date(Date.now() + 18 * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
      const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&begin_date=${beginDate}&end_date=${endDate}&datum=MLLW&station=${encodeURIComponent(station)}&time_zone=gmt&units=metric&application=Sunblock.app&interval=hilo&format=json`;
      const data = await fetchJsonWithTimeout(url, { headers: { "User-Agent": USER_AGENT } }, FETCH_TIMEOUT_MS);
      if (data.error) {
        const msg = String(data.error.message || "Unknown station error");
        const err = new Error(msg);
        err.noaaMessage = msg;
        if (/no station|wrong station|invalid station|cannot find|no predictions/i.test(msg)) err.status = 404;
        throw err;
      }
      if (!Array.isArray(data.predictions) || data.predictions.length === 0) {
        const err = new Error("No tide predictions available for this station");
        err.status = 404;
        err.noaaMessage = err.message;
        throw err;
      }
      return data.predictions;
    },
    { useKv: true, kvWriteIntervalSec: TIDE_UPSTREAM_SEC, staleSec: TIDE_STALE_SEC, negativeCacheSec: NEG_CACHE_SEC }
  );
}

async function fetchWeatherBundle(gridLat, gridLon, exactLat, exactLon, opts, env, ctx) {
  const { includeAqi, includeAlerts, verbose } = opts;
  const isUs = isUsCoordinates(exactLat, exactLon);
  const preferNws = isUs && String(env?.US_WEATHER_PROVIDER || "").toLowerCase() === "nws";
  const shouldFetchNwsAlerts = includeAlerts && !verbose && isUs;

  const fetchOpenMeteo = () => cachedJsonFetch(
    `/v2/om-weather/${gridLat},${gridLon}`,
    WEATHER_TTL_SEC,
    env,
    ctx,
    async () => {
      const data = await fetchJsonWithTimeout(openMeteoWeatherUrl(gridLat, gridLon, env), {}, FETCH_TIMEOUT_MS);
      if (data.error || !data.hourly || !Array.isArray(data.hourly.time) || data.hourly.time.length === 0) {
        throw new Error(data.reason || "Unexpected weather API response");
      }
      return data;
    },
    { useKv: true, kvWriteIntervalSec: WEATHER_KV_WRITE_SEC, staleSec: WEATHER_STALE_SEC }
  );

  const weatherPromise = preferNws
    ? fetchNwsMetricForecast(gridLat, gridLon, exactLat, exactLon, env, ctx).catch((err) => {
        console.error(JSON.stringify({ event: "nws_primary_fallback_om", gridLat, gridLon, error: err.message }));
        return fetchOpenMeteo();
      })
    : fetchOpenMeteo().catch(async (err) => {
        if (isUs && !verbose) {
          console.error(JSON.stringify({ event: "open_meteo_fallback_to_nws", gridLat, gridLon, error: err.message }));
          return await fetchNwsMetricForecast(gridLat, gridLon, exactLat, exactLon, env, ctx);
        }
        throw err;
      });

  // AQI & NWS alerts stay L1-only (0 KV writes; eliminates ~14M KV writes/mo at scale).
  const aqiPromise = includeAqi
    ? cachedJsonFetch(
        `/v1/om-aqi/${gridLat},${gridLon}`,
        AQI_TTL_SEC,
        env,
        ctx,
        async () => {
          const data = await fetchJsonWithTimeout(openMeteoAqiUrl(gridLat, gridLon, env), {}, FETCH_TIMEOUT_MS, AQI_TTL_SEC);
          if (data.error || !data.hourly || !Array.isArray(data.hourly.time)) {
            throw new Error(data.reason || "Invalid AQI response");
          }
          return data;
        },
        { useKv: false }
      ).then((r) => r.data).catch((err) => {
        console.error(JSON.stringify({ event: "aqi_error", gridLat, gridLon, error: err.message }));
        return null;
      })
    : Promise.resolve(null);

  const nwsAlertsPromise = shouldFetchNwsAlerts
    ? cachedJsonFetch(
        `/v1/nws-alerts/${gridLat},${gridLon}`,
        NWS_ALERTS_TTL_SEC,
        env,
        ctx,
        async () => fetchJsonWithTimeout(
          `https://api.weather.gov/alerts/active?point=${exactLat},${exactLon}`,
          { headers: { "User-Agent": USER_AGENT, Accept: "application/geo+json" } },
          NWS_TIMEOUT_MS,
          NWS_ALERTS_TTL_SEC
        ),
        { useKv: false, negativeCacheSec: GEO_TTL_SEC }
      ).then((r) => r.data).catch(() => null)
    : Promise.resolve(null);

  const [weatherRes, aqiData, alertsData] = await Promise.all([weatherPromise, aqiPromise, nwsAlertsPromise]);
  return {
    metricForecast: weatherRes.data,
    tier: weatherRes.tier,
    isStale: weatherRes.isStale,
    staleAgeMs: weatherRes.staleAgeMs,
    source: weatherRes.data?.source === "noaa-nws" ? "noaa-nws" : "open-meteo",
    aqiData,
    alertsData
  };
}

function decodeBase64Json(raw) {
  const str = String(raw || "");
  if (str.length === 0 || str.length > 512) throw new Error("Invalid id length");
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function parseStrictCoord(raw) {
  if (raw === null || raw === undefined) return NaN;
  const s = String(raw).trim();
  if (s === "") return NaN;
  return Number(s);
}

async function sendFeedResponse(request, cacheControl, contentType, disposition, payload, meta, startMs) {
  const etag = await computeWeakEtag(payload);
  const dur = Math.max(0, Date.now() - startMs);
  const headers = corsHeaders({
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    ETag: etag,
    "X-Sunblock-Cache": meta.tier || "ORIGIN",
    "X-Sunblock-Source": meta.source || "open-meteo",
    "X-Sunblock-Data-Status": meta.isStale ? "stale" : "fresh",
    "Server-Timing": `sb;desc="${meta.tier || "ORIGIN"}";dur=${dur}`,
    ...(disposition ? { "Content-Disposition": disposition } : {})
  });

  if (etagMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(payload, { status: 200, headers });
}

async function handleCal(request, url, env, ctx, startMs) {
  const q = url.searchParams;
  const explicitAddr = q.get("zip") || q.get("zipcode") || q.get("address") || q.get("loc") || "";
  let address = sanitizeSingleLine(explicitAddr);

  let latitude;
  let longitude;

  if (q.has("id")) {
    let payload;
    try {
      payload = decodeBase64Json(q.get("id"));
    } catch {
      return plainText(400, "Invalid id parameter");
    }
    if (!payload || typeof payload !== "object") {
      return plainText(400, "Invalid id payload");
    }
    latitude = parseStrictCoord(payload.lat);
    longitude = parseStrictCoord(payload.lon);
    address = sanitizeSingleLine(payload.addr || address);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return plainText(400, "Invalid coordinates in id payload");
    }
    if (!address) address = `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
  } else if (q.has("lat") || q.has("lon")) {
    latitude = parseStrictCoord(q.get("lat"));
    longitude = parseStrictCoord(q.get("lon"));
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return plainText(400, "Invalid lat/lon parameters");
    }
    if (!address) address = `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
  } else if (explicitAddr) {
    const allowed = await checkRateLimit(request, env, "geo");
    if (!allowed) return plainText(429, "Too Many Requests", { "Retry-After": "60" });
    const coords = await geocodeAddress(address, env, ctx, 1);
    if (!coords) {
      return plainText(404, `Location not found: ${address}`);
    }
    latitude = coords.lat;
    longitude = coords.lon;
  } else {
    address = "01915";
    latitude = 42.57;
    longitude = -70.87;
  }

  const isCelsius = (q.get("units") || "").trim().toUpperCase() === "C";
  const maxDays = parseDays(q.get("days"), 14);
  const minUV = parseMinUv(q.get("uv"));
  const minAqi = parseMinAqi(q.get("aqi"));
  const includeNow = parseBoolOption(q.get("now"), true);
  const includeAllDay = parseBoolOption(q.get("allday"), true);
  const includeAlerts = parseBoolOption(q.get("alerts"), true);
  const includePrecip = parseBoolOption(q.get("precip"), true);
  const includeWind = parseBoolOption(q.get("wind"), false);
  const includeSun = parseBoolOption(q.get("sun"), false);
  const verbose = q.has("everything")
    ? (q.get("everything") === "" ? true : parseBoolOption(q.get("everything"), true))
    : false;
  const wantsJson = (q.get("format") || "").toLowerCase() === "json";

  const latRounded = Number(latitude.toFixed(2));
  const lonRounded = Number(longitude.toFixed(2));
  const gridLat = Number(latitude.toFixed(1));
  const gridLon = Number(longitude.toFixed(1));

  let bundle;
  try {
    bundle = await fetchWeatherBundle(
      gridLat,
      gridLon,
      latRounded,
      lonRounded,
      { includeAqi: Number.isFinite(minAqi), includeAlerts, verbose },
      env,
      ctx
    );
  } catch (err) {
    console.error(JSON.stringify({ event: "cal_upstream_error", gridLat, gridLon, status: err.status, error: err.message }));
    return plainText(502, err.status ? `Weather API error: ${err.status}` : "Failed to fetch weather data", { "Retry-After": "120" });
  }

  const forecastData = isCelsius ? bundle.metricForecast : convertMetricForecastToImperial(bundle.metricForecast);
  const stampDate = quantizedStampDate(CAL_TTL_SEC);

  const model = buildWeatherModel(forecastData, {
    latitude: latRounded,
    longitude: lonRounded,
    address,
    minUV,
    minAqi,
    aqiData: bundle.aqiData,
    alertsData: bundle.alertsData,
    includeNow,
    includeAllDay,
    includePrecip,
    includeWind,
    includeSun,
    verbose,
    maxDays,
    staleAgeMs: bundle.staleAgeMs,
    nowDate: stampDate
  });

  const payload = wantsJson ? JSON.stringify(model) : buildWeatherIcs(model, address, stampDate);
  const cc = bundle.isStale
    ? "public, max-age=120, stale-while-revalidate=600, stale-if-error=21600"
    : CAL_CACHE_CONTROL;

  return sendFeedResponse(
    request,
    cc,
    wantsJson ? "application/json; charset=utf-8" : "text/calendar; charset=utf-8",
    wantsJson ? null : "attachment; filename=sunblock.ics",
    payload,
    bundle,
    startMs
  );
}

async function handleTide(request, url, env, ctx, startMs) {
  const q = url.searchParams;
  let station = "8443970";
  if (q.has("id")) {
    const candidate = String(q.get("id")).trim();
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(candidate)) {
      return plainText(400, "Invalid station id");
    }
    station = candidate;
  }

  let loc = q.get("loc") ? sanitizeSingleLine(q.get("loc")) : "";
  let explicitTz = "";
  if (q.has("tz") && q.get("tz").trim() !== "") {
    const candidateTz = q.get("tz").trim();
    if (!isValidTimeZone(candidateTz)) {
      return plainText(400, "Invalid timezone parameter");
    }
    explicitTz = candidateTz;
  }

  const rawUnits = (q.get("units") || "").trim().toLowerCase();
  const isMetric = rawUnits === "m" || rawUnits === "metric";
  const unitLabel = isMetric ? "m" : "ft";
  const maxDays = parseDays(q.get("days"), 14);
  const includeNow = parseBoolOption(q.get("now"), true);
  const includeAllDay = parseBoolOption(q.get("allday"), true);
  const mode = parseTideMode(q.get("mode"));
  const wantsJson = (q.get("format") || "").toLowerCase() === "json";

  let stationMeta;
  let predRes;
  try {
    [stationMeta, predRes] = await Promise.all([
      (!loc || !explicitTz) ? resolveNoaaStationMeta(station, env, ctx) : Promise.resolve({ ok: true, name: loc, timezone: explicitTz }),
      fetchUnifiedNoaaPredictions(station, env, ctx)
    ]);
  } catch (err) {
    console.error(JSON.stringify({ event: "tide_upstream_error", station, status: err.status, error: err.message }));
    if (err.status === 404) return plainText(404, `NOAA tide station not found: ${station}`);
    if (err.noaaMessage) return plainText(502, `Tide API error: ${err.noaaMessage}`, { "Retry-After": "120" });
    return plainText(502, err.status ? `Tide API error: ${err.status}` : "Failed to fetch tide data", { "Retry-After": "120" });
  }

  if (!predRes.data) {
    return plainText(404, `NOAA tide station not found: ${station}`);
  }

  if (!loc && stationMeta.name) loc = stationMeta.name;
  const timezone = explicitTz || stationMeta.timezone || "America/New_York";
  const bucketSec = includeNow ? TIDE_RESP_TTL_SEC : 3600;
  const stampDate = quantizedStampDate(bucketSec);

  const model = buildTideModel(predRes.data, {
    station,
    loc,
    timezone,
    unitLabel,
    sourceUnits: "metric",
    isGmt: true,
    includeNow,
    includeAllDay,
    mode,
    maxDays,
    nowDate: stampDate
  });

  const payload = wantsJson ? JSON.stringify(model) : buildTideIcs(model, stampDate);
  const tideCacheControl = predRes.isStale
    ? "public, max-age=180, stale-while-revalidate=600, stale-if-error=86400"
    : `public, max-age=${bucketSec}, stale-while-revalidate=14400, stale-if-error=${TIDE_STALE_SEC}`;

  return sendFeedResponse(
    request,
    tideCacheControl,
    wantsJson ? "application/json; charset=utf-8" : "text/calendar; charset=utf-8",
    wantsJson ? null : "attachment; filename=sunblock-tides.ics",
    payload,
    { tier: predRes.tier, isStale: predRes.isStale, source: "noaa-coops" },
    startMs
  );
}

// Edge-cached browser APIs (same-origin, zero third-party IP leaks, shared L1+KV cache).
function handleGeo(request) {
  const cf = request.cf || {};
  const lat = Number.parseFloat(cf.latitude);
  const lon = Number.parseFloat(cf.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return jsonResp(200, { ok: false }, { "Cache-Control": "private, no-store" });
  }
  return jsonResp(200, {
    ok: true,
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4)),
    city: sanitizeSingleLine(cf.city || "", 80),
    region: sanitizeSingleLine(cf.region || "", 80),
    regionCode: sanitizeSingleLine(cf.regionCode || "", 16),
    country: sanitizeSingleLine(cf.country || "US", 8).toUpperCase(),
    timezone: sanitizeSingleLine(cf.timezone || "", 64)
  }, { "Cache-Control": "private, no-store" });
}

async function handleStationsApi(env, ctx) {
  const res = await cachedJsonFetch(
    "/v1/noaa-stations-compact",
    STATIONS_TTL_SEC,
    env,
    ctx,
    async () => {
      const data = await fetchJsonWithTimeout(
        "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions",
        { headers: { "User-Agent": USER_AGENT } },
        10000
      );
      const tuples = [];
      for (const s of data.stations || []) {
        const id = String(s.id || "").trim();
        const name = String(s.name || "").trim();
        const state = String(s.state || "").trim();
        const lat = Number.parseFloat(s.lat);
        const lon = Number.parseFloat(s.lng);
        const tzCorr = s.timezonecorr !== null && s.timezonecorr !== undefined && String(s.timezonecorr).trim() !== ""
          ? Number(s.timezonecorr)
          : null;
        if (id && name && Number.isFinite(lat) && Number.isFinite(lon)) {
          tuples.push([id, name, state, Number(lat.toFixed(4)), Number(lon.toFixed(4)), Number.isFinite(tzCorr) ? tzCorr : null]);
        }
      }
      if (tuples.length < 100) throw new Error("Incomplete NOAA stations list");
      return tuples;
    },
    { useKv: true, kvReadCacheTtl: 86400, staleSec: STATIONS_TTL_SEC * 2 }
  );

  return jsonResp(200, res.data, {
    "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800, stale-if-error=604800",
    "X-Sunblock-Cache": res.tier
  });
}

async function handlePreviewApi(request, url, env, ctx, startMs) {
  const q = url.searchParams;
  const lat = parseStrictCoord(q.get("lat"));
  const lon = parseStrictCoord(q.get("lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return jsonResp(400, { error: "Invalid coordinates" });
  }
  const latRounded = Number(lat.toFixed(2));
  const lonRounded = Number(lon.toFixed(2));
  const gridLat = Number(lat.toFixed(1));
  const gridLon = Number(lon.toFixed(1));
  const includeAqi = parseBoolOption(q.get("aqi"), false);
  const includeAlerts = parseBoolOption(q.get("alerts"), true);

  try {
    const bundle = await fetchWeatherBundle(
      gridLat,
      gridLon,
      latRounded,
      lonRounded,
      { includeAqi, includeAlerts, verbose: false },
      env,
      ctx
    );
    const payload = JSON.stringify({
      forecast: bundle.metricForecast,
      aqi: bundle.aqiData,
      alerts: bundle.alertsData,
      source: bundle.source,
      stale: bundle.isStale
    });
    const cc = bundle.isStale
      ? "public, max-age=120, stale-while-revalidate=600"
      : "public, max-age=900, stale-while-revalidate=3600, stale-if-error=21600";
    return sendFeedResponse(request, cc, "application/json; charset=utf-8", null, payload, bundle, startMs);
  } catch (err) {
    console.error(JSON.stringify({ event: "preview_api_error", gridLat, gridLon, error: err.message }));
    return jsonResp(502, { error: "Failed to fetch weather preview" }, { "Retry-After": "60" });
  }
}

async function handleTideApi(request, url, env, ctx, startMs) {
  const station = String(url.searchParams.get("id") || "").trim();
  if (!/^[A-Za-z0-9_-]{1,20}$/.test(station)) {
    return jsonResp(400, { error: "Invalid station id" });
  }
  try {
    const predRes = await fetchUnifiedNoaaPredictions(station, env, ctx);
    if (!predRes.data) return jsonResp(404, { error: "Station not found" });
    const payload = JSON.stringify({
      station,
      isGmt: true,
      sourceUnits: "metric",
      predictions: predRes.data,
      stale: predRes.isStale
    });
    const cc = predRes.isStale
      ? "public, max-age=180, stale-while-revalidate=600"
      : "public, max-age=1800, stale-while-revalidate=14400, stale-if-error=86400";
    return sendFeedResponse(
      request,
      cc,
      "application/json; charset=utf-8",
      null,
      payload,
      { tier: predRes.tier, isStale: predRes.isStale, source: "noaa-coops" },
      startMs
    );
  } catch (err) {
    if (err.status === 404) return jsonResp(404, { error: "Station not found" });
    return jsonResp(502, { error: "Failed to fetch tide predictions" }, { "Retry-After": "60" });
  }
}

async function handleGeocodeApi(request, url, env, ctx) {
  const q = sanitizeSingleLine(url.searchParams.get("q") || "", 80);
  if (q.length < 2) return jsonResp(200, { results: [] }, { "Cache-Control": "public, max-age=3600" });

  const allowed = await checkRateLimit(request, env, "search");
  if (!allowed) return jsonResp(429, { error: "Too many searches" }, { "Retry-After": "60" });

  const results = await geocodeAddress(q, env, ctx, 6);
  return jsonResp(200, { results: Array.isArray(results) ? results : [] }, {
    "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400"
  });
}

async function handleHealth(env) {
  let kvOk = false;
  if (env?.WEATHER_KV) {
    try {
      const sample = await env.WEATHER_KV.get("zip:01", { type: "json", cacheTtl: 86400 });
      kvOk = Boolean(sample && sample["01915"]);
    } catch {
      kvOk = false;
    }
  }
  const status = kvOk ? 200 : 503;
  return jsonResp(status, {
    ok: kvOk,
    version: WORKER_VERSION,
    kv: kvOk ? "ok" : "unavailable",
    weatherMode: env?.US_WEATHER_PROVIDER === "nws"
      ? "us-nws-primary"
      : (env?.OPEN_METEO_API_KEY ? "open-meteo-commercial" : "open-meteo-free")
  }, { "Cache-Control": "no-store" });
}

export default {
  async fetch(request, env, ctx) {
    const startMs = Date.now();
    try {
      const url = new URL(request.url);
      if (url.search.length > 1024) {
        return plainText(414, "Query string too long");
      }
      const pathname = url.pathname;

      if (pathname === "/tides" || pathname === "/tides/") {
        const safeTarget = new URL(`/tide.html${url.search}`, url.origin).toString();
        return new Response(null, {
          status: 302,
          headers: securityHeaders({ Location: safeTarget, "Cache-Control": "public, max-age=3600" })
        });
      }

      if (pathname === "/health") {
        if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
        return handleHealth(env);
      }

      if (pathname === "/geo") {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
        if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
        return handleGeo(request);
      }

      if (pathname === "/api/stations.json") {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
        if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
        return handleStationsApi(env, ctx);
      }

      if (pathname === "/api/preview") {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
        if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
        return handlePreviewApi(request, url, env, ctx, startMs);
      }

      if (pathname === "/api/tide") {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
        if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
        return handleTideApi(request, url, env, ctx, startMs);
      }

      if (pathname === "/api/geocode") {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
        if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
        return handleGeocodeApi(request, url, env, ctx);
      }

      if (pathname === "/cal" || pathname === "/cal/" || pathname === "/cal.ics") {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
        if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
        return handleCal(request, url, env, ctx, startMs);
      }

      if (pathname === "/tide" || pathname === "/tide/" || pathname === "/tide.ics") {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
        if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
        return handleTide(request, url, env, ctx, startMs);
      }

      if (env?.ASSETS) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return plainText(405, "Method Not Allowed");
        }
        const applyHtmlHeaders = (res) => {
          const headers = new Headers(res.headers);
          headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
          headers.set("X-Content-Type-Options", "nosniff");
          headers.set("X-Frame-Options", "DENY");
          headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
          headers.set("Permissions-Policy", "geolocation=(self), camera=(), microphone=(), payment=(), usb=()");
          headers.set(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.open-meteo.com https://air-quality-api.open-meteo.com https://geocoding-api.open-meteo.com https://api.weather.gov https://api.tidesandcurrents.noaa.gov https://api.bigdatacloud.net https://www.google-analytics.com https://*.google-analytics.com https://cloudflareinsights.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
          );
          if (!headers.has("Cache-Control")) {
            headers.set("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
          }
          return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
        };
        if (pathname === "/") {
          const res = await env.ASSETS.fetch(new Request(new URL("/index.html", url.origin), { method: request.method, headers: request.headers }));
          return applyHtmlHeaders(res);
        }
        if (pathname === "/legal" || pathname === "/legal/") {
          const res = await env.ASSETS.fetch(new Request(new URL("/legal.html", url.origin), { method: request.method, headers: request.headers }));
          return applyHtmlHeaders(res);
        }
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status !== 404) return assetRes;
        return plainText(404, "Not Found");
      }

      return plainText(404, "Not Found");
    } catch (err) {
      console.error(JSON.stringify({
        event: "unhandled_worker_error",
        ray: request.headers.get("cf-ray") || "",
        error: err instanceof Error ? err.message : String(err)
      }));
      return plainText(500, "Internal Server Error");
    }
  }
};
