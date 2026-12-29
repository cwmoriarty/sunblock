// Sunblock Cloudflare Worker — edge /cal and /tide .ics/JSON feeds + Static Assets.
// Uses shared public/sunblock-engine.js, 2-tier caching (L1 caches.default + L2 global WEATHER_KV
// with stale-if-error fallback), edge US Census ZIP lookup, and automatic US NOAA/NWS fallback.

import {
  buildTideIcs,
  buildTideModel,
  buildWeatherIcs,
  buildWeatherModel,
  convertMetricForecastToImperial,
  isUsCoordinates,
  noaaStationToTimeZone,
  normalizeNwsHourlyForecast,
  parseBoolOption,
  parseDays,
  parseMinAqi,
  parseMinUv,
  parseTideMode,
  sanitizeSingleLine,
  sanitizeTimeZone
} from "./public/sunblock-engine.js";

const FETCH_TIMEOUT_MS = 7000;
const NWS_TIMEOUT_MS = 3500;

const CAL_TTL_SEC = 900;           // 15 min response cache
const WEATHER_TTL_SEC = 1800;      // 30 min fresh weather cache
const WEATHER_STALE_SEC = 21600;   // 6 hr global KV stale-if-error grace
const AQI_TTL_SEC = 2700;          // 45 min AQI cache
const AQI_STALE_SEC = 21600;       // 6 hr AQI stale grace
const NWS_TTL_SEC = 900;           // 15 min NWS alert cache
const NWS_STALE_SEC = 7200;        // 2 hr NWS alert stale grace
const NWS_POINTS_TTL_SEC = 2592000; // 30 day NWS gridpoints lookup
const TIDE_RESP_TTL_SEC = 3600;    // 1 hr tide response cache
const TIDE_UPSTREAM_SEC = 14400;   // 4 hr NOAA predictions cache
const TIDE_STALE_SEC = 86400;      // 24 hr NOAA stale grace
const GEO_TTL_SEC = 86400;         // 24 hr geocode / station metadata cache

// No s-maxage: per RFC 9111 §4.2.4, omitting s-maxage allows Cloudflare stale-while-revalidate & stale-if-error.
const CAL_CACHE_CONTROL = `public, max-age=${CAL_TTL_SEC}, stale-while-revalidate=3600, stale-if-error=${WEATHER_STALE_SEC}`;
const TIDE_CACHE_CONTROL = `public, max-age=${TIDE_RESP_TTL_SEC}, stale-while-revalidate=14400, stale-if-error=${TIDE_STALE_SEC}`;

const USER_AGENT = "SunblockApp/0.6a (+https://sunblock.app)";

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

function etagMatches(ifNoneMatch, etag) {
  const inm = String(ifNoneMatch || "").trim();
  if (!inm || !etag) return false;
  if (inm === "*" || inm === etag) return true;
  return inm.split(",").map((s) => s.trim()).includes(etag);
}

function baseHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    ...extra
  };
}

function plainText(status, message) {
  return new Response(message, {
    status,
    headers: baseHeaders({ "Content-Type": "text/plain; charset=utf-8" })
  });
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS, edgeCacheTtl = 0) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const fetchOpts = { ...options, signal: controller.signal };
    if (edgeCacheTtl > 0) {
      fetchOpts.cf = { cacheTtl: edgeCacheTtl, cacheEverything: true };
    }
    const res = await fetch(url, fetchOpts);
    if (!res.ok) {
      const err = new Error(`Upstream HTTP ${res.status} ${res.statusText}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// 2-tier cache: L1 per-POP caches.default + L2 global cross-POP WEATHER_KV with stale-if-error fallback.
async function cachedJsonFetch(cacheKeyPath, ttlSec, env, ctx, fetcher, options = {}) {
  const { shouldCache = null, staleSec = 0, useKv = true } = options;
  const cache = getDefaultCache();
  const cacheReq = cache ? new Request(`https://cache.sunblock.app${cacheKeyPath}`) : null;
  const kv = useKv && env?.WEATHER_KV ? env.WEATHER_KV : null;
  const kvKey = `c:${cacheKeyPath}`;

  if (cache && cacheReq) {
    const hit = await cache.match(cacheReq);
    if (hit) return await hit.json();
  }

  let staleData;
  if (kv) {
    try {
      const kvEntry = await kv.get(kvKey, "json");
      if (kvEntry && Object.prototype.hasOwnProperty.call(kvEntry, "data")) {
        if (kvEntry.freshUntil > Date.now()) {
          if (cache && cacheReq) {
            const remSec = Math.max(60, Math.floor((kvEntry.freshUntil - Date.now()) / 1000));
            ctx.waitUntil(cache.put(cacheReq, new Response(JSON.stringify(kvEntry.data), {
              headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${remSec}` }
            })));
          }
          return kvEntry.data;
        }
        staleData = kvEntry.data;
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
      console.error(JSON.stringify({ event: "serving_kv_stale", key: kvKey, error: err.message }));
      return staleData;
    }
    throw err;
  }

  if (!shouldCache || shouldCache(data)) {
    if (cache && cacheReq) {
      ctx.waitUntil(cache.put(cacheReq, new Response(JSON.stringify(data), {
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${ttlSec}` }
      })));
    }
    if (kv) {
      const kvTtl = Math.max(60, ttlSec + staleSec);
      const envelope = JSON.stringify({ data, freshUntil: Date.now() + ttlSec * 1000 });
      ctx.waitUntil(kv.put(kvKey, envelope, { expirationTtl: kvTtl }).catch(() => {}));
    }
  }
  return data;
}

function openMeteoWeatherUrl(gridLat, gridLon, fetchDays, env) {
  const apiKey = env?.OPEN_METEO_API_KEY;
  const host = apiKey ? "https://customer-api.open-meteo.com" : "https://api.open-meteo.com";
  const keyPart = apiKey ? `&apikey=${encodeURIComponent(apiKey)}` : "";
  return `${host}/v1/forecast?latitude=${gridLat}&longitude=${gridLon}&forecast_days=${fetchDays}&current=temperature_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_gusts_10m&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,is_day,uv_index,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m&daily=sunrise,sunset,precipitation_sum,precipitation_probability_max&wind_speed_unit=kmh&precipitation_unit=mm&timezone=auto${keyPart}`;
}

function openMeteoAqiUrl(gridLat, gridLon, env) {
  const apiKey = env?.OPEN_METEO_API_KEY;
  const host = apiKey ? "https://customer-air-quality-api.open-meteo.com" : "https://air-quality-api.open-meteo.com";
  const keyPart = apiKey ? `&apikey=${encodeURIComponent(apiKey)}` : "";
  return `${host}/v1/air-quality?latitude=${gridLat}&longitude=${gridLon}&forecast_days=7&hourly=us_aqi,pm2_5&timezone=auto${keyPart}`;
}

// Public-domain US NOAA/NWS hourly forecast adapter (used as automatic US fallback or opt-in primary).
async function fetchNwsMetricForecast(gridLat, gridLon, env, ctx) {
  const nwsHeaders = { "User-Agent": USER_AGENT, Accept: "application/geo+json" };
  const pointMeta = await cachedJsonFetch(
    `/v1/nws-points/${gridLat},${gridLon}`,
    NWS_POINTS_TTL_SEC,
    env,
    ctx,
    async () => {
      const p = await fetchJsonWithTimeout(`https://api.weather.gov/points/${gridLat},${gridLon}`, { headers: nwsHeaders }, FETCH_TIMEOUT_MS, NWS_POINTS_TTL_SEC);
      const hourlyUrl = p?.properties?.forecastHourly;
      if (!hourlyUrl) throw new Error("Missing NWS forecastHourly URL");
      return { hourlyUrl, timeZone: p.properties.timeZone || "America/New_York" };
    },
    { staleSec: NWS_POINTS_TTL_SEC }
  );

  const hourlyResp = await cachedJsonFetch(
    `/v1/nws-hourly/${gridLat},${gridLon}`,
    WEATHER_TTL_SEC,
    env,
    ctx,
    async () => {
      const fh = await fetchJsonWithTimeout(pointMeta.hourlyUrl, { headers: nwsHeaders }, FETCH_TIMEOUT_MS, WEATHER_TTL_SEC);
      if (!Array.isArray(fh?.properties?.periods) || fh.properties.periods.length === 0) {
        throw new Error("Empty NWS hourly periods");
      }
      return fh.properties.periods;
    },
    { staleSec: WEATHER_STALE_SEC }
  );

  return normalizeNwsHourlyForecast(hourlyResp, pointMeta.timeZone);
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
      bucket = await env.WEATHER_KV.get(`zip:${prefix}`, "json");
      if (bucket && cache && cacheReq) {
        ctx.waitUntil(cache.put(cacheReq, new Response(JSON.stringify(bucket), {
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `public, max-age=${GEO_TTL_SEC}` }
        })));
      }
    } catch {
      return null;
    }
  }
  const pair = bucket?.[zip];
  if (Array.isArray(pair) && pair.length >= 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) {
    return { lat: pair[0], lon: pair[1] };
  }
  return null;
}

async function geocodeAddress(input, env, ctx) {
  const query = sanitizeSingleLine(input, 100);
  if (!query) return null;

  if (/^\d{5}$/.test(query)) {
    const kvCoords = await lookupUsZipFromKv(query, env, ctx);
    if (kvCoords) return kvCoords;
  }

  const keyPath = `/v1/geo/${encodeURIComponent(query.toLowerCase())}`;
  return cachedJsonFetch(keyPath, GEO_TTL_SEC, env, ctx, async () => {
    if (/^\d{5}$/.test(query)) {
      try {
        const zipData = await fetchJsonWithTimeout(`https://api.zippopotam.us/us/${query}`, {}, FETCH_TIMEOUT_MS, GEO_TTL_SEC);
        if (zipData.places && zipData.places.length > 0) {
          const lat = Number.parseFloat(zipData.places[0].latitude);
          const lon = Number.parseFloat(zipData.places[0].longitude);
          if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
        }
      } catch (err) {
        console.error(JSON.stringify({ event: "geocode_zip_error", query, error: err.message }));
      }
    }

    try {
      const omUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=en&format=json`;
      const omData = await fetchJsonWithTimeout(omUrl, {}, FETCH_TIMEOUT_MS, GEO_TTL_SEC);
      if (Array.isArray(omData.results) && omData.results.length > 0) {
        const lat = Number(omData.results[0].latitude);
        const lon = Number(omData.results[0].longitude);
        if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
      }
    } catch (err) {
      console.error(JSON.stringify({ event: "geocode_om_error", query, error: err.message }));
    }

    // Nominatim is opt-in only (ALLOW_NOMINATIM_FALLBACK="1") to avoid OSM's 1 req/sec server-proxy ban at scale.
    if (env?.ALLOW_NOMINATIM_FALLBACK === "1") {
      try {
        const osmUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=1`;
        const osmData = await fetchJsonWithTimeout(osmUrl, { headers: { "User-Agent": USER_AGENT } }, FETCH_TIMEOUT_MS, GEO_TTL_SEC);
        if (Array.isArray(osmData) && osmData.length > 0) {
          const lat = Number.parseFloat(osmData[0].lat);
          const lon = Number.parseFloat(osmData[0].lon);
          if (Number.isFinite(lat) && Number.isFinite(lon)) return { lat, lon };
        }
      } catch (err) {
        console.error(JSON.stringify({ event: "geocode_osm_error", query, error: err.message }));
      }
    }

    return null;
  }, { shouldCache: (val) => val !== null, staleSec: GEO_TTL_SEC });
}

async function resolveNoaaStationMeta(station, env, ctx) {
  const keyPath = `/v1/noaa-station/${encodeURIComponent(station)}`;
  return cachedJsonFetch(keyPath, GEO_TTL_SEC, env, ctx, async () => {
    try {
      const data = await fetchJsonWithTimeout(
        `https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/${encodeURIComponent(station)}.json`,
        { headers: { "User-Agent": USER_AGENT } },
        FETCH_TIMEOUT_MS,
        GEO_TTL_SEC
      );
      const info = Array.isArray(data.stations) && data.stations[0] ? data.stations[0] : null;
      if (!info) return { ok: false, name: "", timezone: "America/New_York" };
      const name = sanitizeSingleLine(`${info.name}${info.state ? `, ${info.state}` : ""}`);
      const timezone = noaaStationToTimeZone(info.state, info.timezonecorr);
      return { ok: true, name, timezone };
    } catch {
      return { ok: false, name: "", timezone: "America/New_York" };
    }
  }, { shouldCache: (val) => Boolean(val && val.ok), staleSec: GEO_TTL_SEC * 7 });
}

function decodeBase64Json(raw) {
  const normalized = String(raw).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function sendFeedResponse(request, cacheKeyPath, cacheControl, contentType, disposition, payload, ctx) {
  const etag = await computeWeakEtag(payload);
  const headers = baseHeaders({
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    ETag: etag,
    ...(disposition ? { "Content-Disposition": disposition } : {})
  });

  const fullResponse = new Response(payload, { status: 200, headers });
  const cache = getDefaultCache();
  if (cache && cacheKeyPath) {
    ctx.waitUntil(cache.put(new Request(`https://cache.sunblock.app${cacheKeyPath}`), fullResponse.clone()));
  }

  if (etagMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return fullResponse;
}

async function matchCachedFeedResponse(request, cacheKeyPath, cacheControl) {
  const cache = getDefaultCache();
  if (!cache || !cacheKeyPath) return null;
  const hit = await cache.match(new Request(`https://cache.sunblock.app${cacheKeyPath}`));
  if (!hit) return null;
  const headers = new Headers(hit.headers);
  if (cacheControl) headers.set("Cache-Control", cacheControl);
  const etag = headers.get("etag");
  if (etagMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(hit.body, { status: 200, headers });
}

async function handleCal(request, url, env, ctx) {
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
    latitude = Number(payload.lat);
    longitude = Number(payload.lon);
    address = sanitizeSingleLine(payload.addr || address);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return plainText(400, "Invalid coordinates in id payload");
    }
    if (!address) address = `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
  } else if (q.has("lat") || q.has("lon")) {
    latitude = Number(q.get("lat"));
    longitude = Number(q.get("lon"));
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return plainText(400, "Invalid lat/lon parameters");
    }
    if (!address) address = `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
  } else {
    if (!address) address = "01915";
    latitude = 42.56;
    longitude = -70.88;
    const coords = await geocodeAddress(address, env, ctx);
    if (coords) {
      latitude = coords.lat;
      longitude = coords.lon;
    }
  }

  const isCelsius = (q.get("units") || "").trim().toUpperCase() === "C";
  const maxDays = parseDays(q.get("days"), 14);
  const fetchDays = maxDays <= 14 ? 14 : 16;
  const minUV = parseMinUv(q.get("uv"));
  const minAqi = parseMinAqi(q.get("aqi"));
  const includeNow = parseBoolOption(q.get("now"), true);
  const includeAllDay = parseBoolOption(q.get("allday"), true);
  const includeAlerts = parseBoolOption(q.get("alerts"), true);
  const includePrecip = parseBoolOption(q.get("precip"), true);
  const includeWind = parseBoolOption(q.get("wind"), false);
  const includeSun = parseBoolOption(q.get("sun"), false);
  const verbose = Boolean(q.get("everything"));
  const wantsJson = (q.get("format") || "").toLowerCase() === "json";

  const latRounded = Number(latitude.toFixed(2));
  const lonRounded = Number(longitude.toFixed(2));
  const gridLat = Number(latitude.toFixed(1));
  const gridLon = Number(longitude.toFixed(1));

  const canonicalKey = `/v1/cal?g=${gridLat},${gridLon}&p=${latRounded},${lonRounded}&a=${encodeURIComponent(address)}&u=${isCelsius ? "C" : "F"}&d=${maxDays}&uv=${minUV}&aqi=${minAqi}&f=${includeNow ? 1 : 0}${includeAllDay ? 1 : 0}${includeAlerts ? 1 : 0}${includePrecip ? 1 : 0}${includeWind ? 1 : 0}${includeSun ? 1 : 0}${verbose ? 1 : 0}&fmt=${wantsJson ? "j" : "i"}`;

  const cached = await matchCachedFeedResponse(request, canonicalKey, CAL_CACHE_CONTROL);
  if (cached) return cached;

  const isUs = isUsCoordinates(gridLat, gridLon);
  const preferNws = isUs && !verbose && String(env?.US_WEATHER_PROVIDER || "").toLowerCase() === "nws";
  const shouldFetchNwsAlerts = includeAlerts && !verbose && isUs;

  const fetchOpenMeteo = () => cachedJsonFetch(
    `/v1/om-weather/${gridLat},${gridLon},${fetchDays}`,
    WEATHER_TTL_SEC,
    env,
    ctx,
    async () => {
      const data = await fetchJsonWithTimeout(
        openMeteoWeatherUrl(gridLat, gridLon, fetchDays, env),
        {},
        FETCH_TIMEOUT_MS,
        WEATHER_TTL_SEC
      );
      if (!data.hourly || !Array.isArray(data.hourly.time)) {
        throw new Error("Unexpected weather API response");
      }
      return data;
    },
    { staleSec: WEATHER_STALE_SEC }
  );

  let metricForecast;
  let aqiData = null;
  let alertsData = null;
  try {
    const weatherPromise = preferNws
      ? fetchNwsMetricForecast(gridLat, gridLon, env, ctx).catch(() => fetchOpenMeteo())
      : fetchOpenMeteo().catch(async (err) => {
          if (isUs && !verbose) {
            console.error(JSON.stringify({ event: "open_meteo_fallback_to_nws", gridLat, gridLon, error: err.message }));
            return await fetchNwsMetricForecast(gridLat, gridLon, env, ctx);
          }
          throw err;
        });

    const aqiPromise = Number.isFinite(minAqi)
      ? cachedJsonFetch(
          `/v1/om-aqi/${gridLat},${gridLon}`,
          AQI_TTL_SEC,
          env,
          ctx,
          async () => fetchJsonWithTimeout(openMeteoAqiUrl(gridLat, gridLon, env), {}, FETCH_TIMEOUT_MS, AQI_TTL_SEC),
          { staleSec: AQI_STALE_SEC }
        ).catch((err) => {
          console.error(JSON.stringify({ event: "aqi_error", gridLat, gridLon, error: err.message }));
          return null;
        })
      : Promise.resolve(null);

    const nwsAlertsPromise = shouldFetchNwsAlerts
      ? cachedJsonFetch(
          `/v1/nws-alerts/${gridLat},${gridLon}`,
          NWS_TTL_SEC,
          env,
          ctx,
          async () => fetchJsonWithTimeout(
            `https://api.weather.gov/alerts/active?point=${gridLat},${gridLon}`,
            { headers: { "User-Agent": USER_AGENT, Accept: "application/geo+json" } },
            NWS_TIMEOUT_MS,
            NWS_TTL_SEC
          ),
          { staleSec: NWS_STALE_SEC }
        ).catch(() => null)
      : Promise.resolve(null);

    [metricForecast, aqiData, alertsData] = await Promise.all([weatherPromise, aqiPromise, nwsAlertsPromise]);
  } catch (err) {
    console.error(JSON.stringify({ event: "cal_upstream_error", gridLat, gridLon, status: err.status, error: err.message }));
    return plainText(502, err.status ? `Weather API error: ${err.status}` : "Failed to fetch weather data");
  }

  const forecastData = isCelsius ? metricForecast : convertMetricForecastToImperial(metricForecast);

  const model = buildWeatherModel(forecastData, {
    latitude: latRounded,
    longitude: lonRounded,
    address,
    minUV,
    minAqi,
    aqiData,
    alertsData,
    includeNow,
    includeAllDay,
    includePrecip,
    includeWind,
    includeSun,
    verbose,
    maxDays
  });

  const payload = wantsJson
    ? JSON.stringify(model)
    : buildWeatherIcs(model, address, quantizedStampDate(CAL_TTL_SEC));

  return sendFeedResponse(
    request,
    canonicalKey,
    CAL_CACHE_CONTROL,
    wantsJson ? "application/json; charset=utf-8" : "text/calendar; charset=utf-8",
    wantsJson ? null : "attachment; filename=sunblock.ics",
    payload,
    ctx
  );
}

async function handleTide(request, url, env, ctx) {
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
  const explicitTz = q.get("tz") ? sanitizeTimeZone(q.get("tz"), "") : "";
  const rawUnits = (q.get("units") || "").trim().toLowerCase();
  const isMetric = rawUnits === "m" || rawUnits === "metric";
  const noaaUnits = isMetric ? "metric" : "english";
  const unitLabel = isMetric ? "m" : "ft";
  const maxDays = parseDays(q.get("days"), 14);
  const fetchDays = maxDays <= 14 ? 14 : 16;
  const includeNow = parseBoolOption(q.get("now"), true);
  const includeAllDay = parseBoolOption(q.get("allday"), true);
  const mode = parseTideMode(q.get("mode"));
  const wantsJson = (q.get("format") || "").toLowerCase() === "json";

  const canonicalKey = `/v1/tide?id=${encodeURIComponent(station)}&l=${encodeURIComponent(loc)}&tz=${encodeURIComponent(explicitTz)}&u=${noaaUnits}&d=${maxDays}&f=${includeNow ? 1 : 0}${includeAllDay ? 1 : 0}&m=${mode}&fmt=${wantsJson ? "j" : "i"}`;

  const cached = await matchCachedFeedResponse(request, canonicalKey, TIDE_CACHE_CONTROL);
  if (cached) return cached;

  const beginDate = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
  const endDate = new Date(Date.now() + (fetchDays + 2) * 86400000).toISOString().slice(0, 10).replace(/-/g, "");

  let stationMeta;
  let forecastData;
  try {
    [stationMeta, forecastData] = await Promise.all([
      (!loc || !explicitTz) ? resolveNoaaStationMeta(station, env, ctx) : Promise.resolve({ ok: true, name: loc, timezone: explicitTz }),
      cachedJsonFetch(
        `/v1/noaa-tide/${encodeURIComponent(station)}/${beginDate}-${endDate}/${noaaUnits}`,
        TIDE_UPSTREAM_SEC,
        env,
        ctx,
        async () => {
          const forecastURL = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&begin_date=${beginDate}&end_date=${endDate}&datum=MLLW&station=${encodeURIComponent(station)}&time_zone=lst_ldt&units=${noaaUnits}&application=Sunblock.app&interval=hilo&format=json`;
          const data = await fetchJsonWithTimeout(
            forecastURL,
            { headers: { "User-Agent": USER_AGENT } },
            FETCH_TIMEOUT_MS,
            TIDE_UPSTREAM_SEC
          );
          if (data.error) {
            const err = new Error(data.error.message || "Unknown station error");
            err.noaaMessage = data.error.message;
            throw err;
          }
          if (!Array.isArray(data.predictions)) {
            throw new Error("Unexpected tide API response");
          }
          return data;
        },
        { staleSec: TIDE_STALE_SEC }
      )
    ]);
  } catch (err) {
    console.error(JSON.stringify({ event: "tide_upstream_error", station, status: err.status, error: err.message }));
    if (err.noaaMessage) return plainText(502, `Tide API error: ${err.noaaMessage}`);
    return plainText(502, err.status ? `Tide API error: ${err.status}` : "Failed to fetch tide data");
  }

  if (!loc && stationMeta.name) loc = stationMeta.name;
  const timezone = explicitTz || stationMeta.timezone || "America/New_York";

  const model = buildTideModel(forecastData.predictions, {
    station,
    loc,
    timezone,
    unitLabel,
    includeNow,
    includeAllDay,
    mode,
    maxDays
  });

  const payload = wantsJson
    ? JSON.stringify(model)
    : buildTideIcs(model, quantizedStampDate(TIDE_RESP_TTL_SEC));

  return sendFeedResponse(
    request,
    canonicalKey,
    TIDE_CACHE_CONTROL,
    wantsJson ? "application/json; charset=utf-8" : "text/calendar; charset=utf-8",
    wantsJson ? null : "attachment; filename=sunblock-tides.ics",
    payload,
    ctx
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === "/tides" || pathname === "/tides/") {
      return Response.redirect(new URL(`/tide.html${url.search}`, url.origin).toString(), 302);
    }

    if (pathname === "/cal" || pathname.startsWith("/cal/")) {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: baseHeaders() });
      if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
      return handleCal(request, url, env, ctx);
    }

    if (pathname === "/tide" || pathname.startsWith("/tide/")) {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: baseHeaders() });
      if (request.method !== "GET" && request.method !== "HEAD") return plainText(405, "Method Not Allowed");
      return handleTide(request, url, env, ctx);
    }

    if (env?.ASSETS) {
      if (pathname === "/") {
        return env.ASSETS.fetch(new Request(new URL("/index.html", url.origin), request));
      }
      if (pathname === "/legal" || pathname === "/legal/") {
        return env.ASSETS.fetch(new Request(new URL("/legal.html", url.origin), request));
      }
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) return assetRes;
      if (!pathname.includes(".")) {
        return env.ASSETS.fetch(new Request(new URL("/index.html", url.origin), request));
      }
      return assetRes;
    }

    return plainText(404, "Not Found");
  }
};
