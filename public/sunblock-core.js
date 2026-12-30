// Browser-only geolocation (/geo via Cloudflare request.cf), search (/api/geocode),
// edge-cached weather/tide previews (/api/preview, /api/tide, /api/stations.json),
// platform detection, and clipboard helpers.
// Forecast and tide modeling lives solely in ./sunblock-engine.js (shared with worker.js).

import {
  buildTideModel,
  buildWeatherModel,
  convertMetricForecastToImperial,
  formatLocalClock,
  isUsCoordinates,
  noaaStationToTimeZone
} from "./sunblock-engine.js";

export {
  convertMetricForecastToImperial,
  isUsCoordinates,
  noaaStationToTimeZone
};

export const formatClockFromIso = formatLocalClock;

export const US_STATES = {
  Alabama: "AL", Alaska: "AK", Arizona: "AZ", Arkansas: "AR", California: "CA",
  Colorado: "CO", Connecticut: "CT", Delaware: "DE", Florida: "FL", Georgia: "GA",
  Hawaii: "HI", Idaho: "ID", Illinois: "IL", Indiana: "IN", Iowa: "IA",
  Kansas: "KS", Kentucky: "KY", Louisiana: "LA", Maine: "ME", Maryland: "MD",
  Massachusetts: "MA", Michigan: "MI", Minnesota: "MN", Mississippi: "MS", Missouri: "MO",
  Montana: "MT", Nebraska: "NE", Nevada: "NV", "New Hampshire": "NH", "New Jersey": "NJ",
  "New Mexico": "NM", "New York": "NY", "North Carolina": "NC", "North Dakota": "ND", Ohio: "OH",
  Oklahoma: "OK", Oregon: "OR", Pennsylvania: "PA", "Rhode Island": "RI", "South Carolina": "SC",
  "South Dakota": "SD", Tennessee: "TN", Texas: "TX", Utah: "UT", Vermont: "VT",
  Virginia: "VA", Washington: "WA", "West Virginia": "WV", Wisconsin: "WI", Wyoming: "WY",
  "District of Columbia": "DC"
};

export function earthDistanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => deg * (Math.PI / 180);
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const wrappedLon = (((lon2 - lon1) + 540) % 360) - 180;
  const dLon = toRad(wrappedLon);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function isApplePlatform() {
  if (typeof navigator === "undefined") return true;
  const ua = navigator.userAgent || "";
  const plat = navigator.userAgentData?.platform || navigator.platform || "";
  return /Mac|iPhone|iPad|iPod/i.test(plat) || /Mac OS X|iPhone|iPad|iPod/i.test(ua);
}

export function isMobileDevice() {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
  return window.matchMedia?.("(pointer: coarse) and (max-width: 820px)")?.matches || false;
}

function fetchWithTimeout(url, timeoutMs = 4500, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", () => controller.abort(), { once: true });
    }
  }
  return fetch(url, { signal: controller.signal }).finally(() => clearTimeout(timer));
}

export function formatRegionCode(region, regionCode, country) {
  if ((country || "").toUpperCase() === "US") {
    return regionCode || US_STATES[region] || region || "";
  }
  return regionCode || region || "";
}

const REV_GEO_LS_KEY = "sunblock_revgeo_v1";

export async function reverseGeocodeCoords(lat, lon) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const rawMap = loadSavedState(REV_GEO_LS_KEY);
  const cachedMap = rawMap && typeof rawMap === "object" && !Array.isArray(rawMap) ? rawMap : {};
  const cached = cachedMap[key];
  if (cached && cached.expiresAt > Date.now() && typeof cached.name === "string" && cached.name) {
    return { name: cached.name, lat, lon, country: cached.country || (isUsCoordinates(lat, lon) ? "US" : "") };
  }

  const res = await fetchWithTimeout(
    `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&localityLanguage=en`,
    4500
  );
  if (!res.ok) throw new Error(`Reverse geocode failed: ${res.status}`);
  const bdc = await res.json();
  const city = bdc.city || bdc.locality || bdc.principalSubdivision || "";
  const country = (bdc.countryCode || (isUsCoordinates(lat, lon) ? "US" : "")).toUpperCase();
  const isoSub = bdc.principalSubdivisionCode ? bdc.principalSubdivisionCode.split("-")[1] : "";
  const stateAbbr = formatRegionCode(bdc.principalSubdivision, isoSub, country);
  const label = city
    ? (stateAbbr && stateAbbr !== city ? `${city}, ${stateAbbr}` : city)
    : `${lat.toFixed(2)}, ${lon.toFixed(2)}`;

  const next = { ...cachedMap, [key]: { name: label, country, expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 } };
  const keys = Object.keys(next);
  if (keys.length > 24) delete next[keys[0]];
  saveState(REV_GEO_LS_KEY, next);
  return { name: label, lat, lon, country };
}

// Fast, zero-third-party geolocation via same-origin Cloudflare Worker /geo (request.cf).
export async function detectIpLocation() {
  const res = await fetchWithTimeout("/geo", 2500);
  if (!res.ok) throw new Error(`Edge geo HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.ok || !Number.isFinite(data.lat) || !Number.isFinite(data.lon)) {
    throw new Error("Edge geo unavailable");
  }
  const country = (data.country || "US").toUpperCase();
  const stateAbbr = formatRegionCode(data.region, data.regionCode, country);
  const city = data.city || "Your Location";
  const name = stateAbbr && stateAbbr !== city ? `${city}, ${stateAbbr}` : city;
  return {
    name,
    lat: data.lat,
    lon: data.lon,
    country,
    timezone: data.timezone || ""
  };
}

// Same-origin geocoding via /api/geocode (KV US Census ZIPs + state-aware Open-Meteo search).
export async function searchLocations(query, signal) {
  const trimmed = (query || "").trim();
  if (trimmed.length < 2) return [];

  try {
    const res = await fetchWithTimeout(`/api/geocode?q=${encodeURIComponent(trimmed)}`, 4500, signal);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.results)) return data.results;
    }
  } catch (err) {
    if (err.name === "AbortError") throw err;
  }

  // Fallback for standalone local static testing without Worker
  const omUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=6&language=en&format=json`;
  const res = await fetchWithTimeout(omUrl, 4500, signal);
  if (!res.ok) throw new Error(`Geocoding failed: ${res.status}`);
  const data = await res.json();
  return (data.results || []).map((item) => {
    const country = (item.country_code || "US").toUpperCase();
    const stateAbbr = formatRegionCode(item.admin1, "", country);
    const shortName = stateAbbr && country === "US"
      ? `${item.name}, ${stateAbbr}`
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

export function parseLocalDateKey(dateKey) {
  if (typeof dateKey !== "string") return null;
  const m = dateKey.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function formatLocalDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function getCurrentTimeInTimezone(timeZone) {
  const now = new Date();
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).formatToParts(now);
      const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
      const h = Number(map.hour) % 24;
      const min = Number(map.minute);
      if (map.year && map.month && map.day && Number.isFinite(h) && Number.isFinite(min)) {
        return {
          dateKey: `${map.year}-${map.month}-${map.day}`,
          hour: h,
          minute: min
        };
      }
    } catch {
      // Invalid timezone name: fall back to local clock
    }
  }
  return {
    dateKey: formatLocalDateKey(now),
    hour: now.getHours(),
    minute: now.getMinutes()
  };
}

export function buildOutlookSubscribeUrl(httpsFeedUrl, calendarName) {
  const qs = new URLSearchParams({ url: httpsFeedUrl, name: calendarName });
  return `https://outlook.live.com/calendar/0/addfromweb?${qs.toString()}`;
}

export function buildOutlook365SubscribeUrl(httpsFeedUrl, calendarName) {
  const qs = new URLSearchParams({ url: httpsFeedUrl, name: calendarName });
  return `https://outlook.office.com/calendar/0/addfromweb?${qs.toString()}`;
}

export function buildClientWeatherModel(forecastData, options = {}) {
  return buildWeatherModel(forecastData, {
    ...options,
    includeAllDay: false,
    minAqi: options.minAqi !== undefined ? options.minAqi : (options.includeAqi ? 101 : Infinity)
  });
}

export function buildClientTideModel(predictions, options = {}) {
  return buildTideModel(predictions, {
    ...options,
    includeAllDay: false
  });
}

// Bounded memory cache + compact localStorage SWR for instant <1 ms toggle & unit switches.
const MAX_CLIENT_CACHE = 24;
const WEATHER_LS_KEY = "sunblock_weather_swr_v2";
const rawBundleCache = new Map();
const previewInFlight = new Map();

function setBoundedCache(map, key, value) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= MAX_CLIENT_CACHE) map.delete(map.keys().next().value);
  map.set(key, value);
}

export function getCachedWeatherPreview(params) {
  const { lat, lon, units, minUV = 3, includeAqi = false, includeAlerts = true, includeNow = true, includePrecip = true, includeWind = false, includeSun = false } = params;
  const gridKey = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  let entry = rawBundleCache.get(gridKey);
  if (!entry || entry.hardExpiresAt <= Date.now()) {
    const saved = loadSavedState(WEATHER_LS_KEY);
    if (saved && saved.key === gridKey && saved.hardExpiresAt > Date.now() && saved.forecast?.hourly) {
      entry = saved;
      setBoundedCache(rawBundleCache, gridKey, saved);
    } else {
      entry = null;
    }
  }
  if (!entry?.forecast) return null;
  const forecastData = units === "C" ? entry.forecast : convertMetricForecastToImperial(entry.forecast);
  return buildClientWeatherModel(forecastData, {
    latitude: lat,
    longitude: lon,
    minUV,
    includeAqi,
    aqiData: includeAqi ? (entry.aqi || null) : null,
    alertsData: includeAlerts ? (entry.alerts || null) : null,
    includeNow,
    includePrecip,
    includeWind,
    includeSun,
    maxDays: 14
  });
}

export async function fetchWeatherPreview(params, signal) {
  const {
    lat,
    lon,
    units,
    minUV = 3,
    includeAqi = false,
    includeAlerts = true,
    includeNow = true,
    includePrecip = true,
    includeWind = false,
    includeSun = false
  } = params;

  const gridKey = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  const cached = rawBundleCache.get(gridKey);
  const needsAqiFetch = includeAqi && !cached?.aqi;
  if (cached && cached.expiresAt > Date.now() && !needsAqiFetch) {
    const forecastData = units === "C" ? cached.forecast : convertMetricForecastToImperial(cached.forecast);
    return {
      model: buildClientWeatherModel(forecastData, {
        latitude: lat,
        longitude: lon,
        minUV,
        includeAqi,
        aqiData: includeAqi ? (cached.aqi || null) : null,
        alertsData: includeAlerts ? (cached.alerts || null) : null,
        includeNow,
        includePrecip,
        includeWind,
        includeSun,
        maxDays: 14
      }),
      source: cached.source || "cache",
      stale: Boolean(cached.stale)
    };
  }

  const reqKey = `${gridKey}|${includeAqi ? 1 : 0}|${includeAlerts ? 1 : 0}`;
  let pending = previewInFlight.get(reqKey);
  if (!pending) {
    const apiUrl = `/api/preview?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}&aqi=${includeAqi ? 1 : 0}&alerts=${includeAlerts ? 1 : 0}`;
    pending = fetchWithTimeout(apiUrl, 7500)
      .then((res) => {
        if (!res.ok) throw new Error(`Preview API HTTP ${res.status}`);
        return res.json();
      })
      .then((bundle) => {
        if (!bundle?.forecast?.hourly) throw new Error("Invalid preview bundle");
        const entry = {
          key: gridKey,
          forecast: bundle.forecast,
          aqi: bundle.aqi || cached?.aqi || null,
          alerts: bundle.alerts || null,
          source: bundle.source || "open-meteo",
          stale: Boolean(bundle.stale),
          expiresAt: Date.now() + 15 * 60 * 1000,
          hardExpiresAt: Date.now() + 6 * 60 * 60 * 1000
        };
        setBoundedCache(rawBundleCache, gridKey, entry);
        saveState(WEATHER_LS_KEY, entry);
        return entry;
      })
      .finally(() => previewInFlight.delete(reqKey));
    previewInFlight.set(reqKey, pending);
  }

  const entry = await pending;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const forecastData = units === "C" ? entry.forecast : convertMetricForecastToImperial(entry.forecast);
  return {
    model: buildClientWeatherModel(forecastData, {
      latitude: lat,
      longitude: lon,
      minUV,
      includeAqi,
      aqiData: includeAqi ? (entry.aqi || null) : null,
      alertsData: includeAlerts ? (entry.alerts || null) : null,
      includeNow,
      includePrecip,
      includeWind,
      includeSun,
      maxDays: 14
    }),
    source: entry.source,
    stale: entry.stale
  };
}

// Edge-cached compacted NOAA stations (~55 KB Brotli vs 2.04 MB raw NOAA dump; zero localStorage bloat).
let noaaStationsCache = null;
let noaaStationsPromise = null;

function hydrateCompactStations(tuples) {
  const out = [];
  for (const row of tuples || []) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [id, name, state, lat, lon, tzCorr] = row;
    if (typeof id !== "string" || typeof name !== "string" || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    out.push({
      id,
      name,
      state: typeof state === "string" ? state : "",
      lat,
      lon,
      tz: noaaStationToTimeZone(state, tzCorr)
    });
  }
  return out;
}

export async function fetchNoaaTideStations() {
  if (noaaStationsCache) return noaaStationsCache;

  // Clean up legacy 250 KB station blob from localStorage if present
  try { localStorage.removeItem("sunblock_noaa_stations_v2"); } catch { /* ignore */ }

  if (!noaaStationsPromise) {
    noaaStationsPromise = fetchWithTimeout("/api/stations.json", 8000)
      .then((res) => {
        if (!res.ok) throw new Error(`Stations API HTTP ${res.status}`);
        return res.json();
      })
      .then((tuples) => {
        const list = hydrateCompactStations(tuples);
        if (list.length < 100) throw new Error("Incomplete station list");
        noaaStationsCache = list;
        return list;
      })
      .catch((err) => {
        noaaStationsPromise = null;
        throw err;
      });
  }
  return noaaStationsPromise;
}

export function findNearestTideStations(stations, lat, lon, limit = 6) {
  const best = [];
  for (let i = 0; i < stations.length; i++) {
    const s = stations[i];
    const dist = earthDistanceKm(lat, lon, s.lat, s.lon);
    if (best.length < limit || dist < best[best.length - 1].distanceKm) {
      const entry = { ...s, distanceKm: dist };
      let pos = best.length;
      while (pos > 0 && best[pos - 1].distanceKm > dist) pos--;
      best.splice(pos, 0, entry);
      if (best.length > limit) best.pop();
    }
  }
  return best;
}

export function searchTideStations(stations, query, limit = 8) {
  const q = (query || "").trim().toLowerCase();
  if (!q) return [];
  const scored = [];
  for (const s of stations) {
    const idLower = s.id.toLowerCase();
    const nameLower = s.name.toLowerCase();
    const fullLower = s.state ? `${nameLower}, ${s.state.toLowerCase()}` : nameLower;
    let rank = 0;
    if (idLower === q) rank = 100;
    else if (idLower.startsWith(q)) rank = 90;
    else if (nameLower.startsWith(q)) rank = 80;
    else if (fullLower.includes(q)) rank = 50;
    if (rank > 0) scored.push({ station: s, rank });
  }
  scored.sort((a, b) => b.rank - a.rank || a.station.name.localeCompare(b.station.name));
  return scored.slice(0, limit).map((item) => item.station);
}

const TIDE_LS_KEY = "sunblock_tide_swr_v2";
const rawTideCache = new Map();
const tideInFlight = new Map();

export function getCachedTidePreview(params) {
  const { stationId, stationName, timezone = "America/New_York", units = "english", includeNow = true, mode = "all" } = params;
  const unitLabel = units === "metric" ? "m" : "ft";
  let entry = rawTideCache.get(stationId);
  if (!entry || entry.hardExpiresAt <= Date.now()) {
    const saved = loadSavedState(TIDE_LS_KEY);
    if (saved && saved.stationId === stationId && saved.hardExpiresAt > Date.now() && Array.isArray(saved.predictions)) {
      entry = saved;
      setBoundedCache(rawTideCache, stationId, saved);
    } else {
      entry = null;
    }
  }
  if (!entry?.predictions) return null;
  return buildClientTideModel(entry.predictions, {
    stationId,
    stationName,
    timezone,
    unitLabel,
    sourceUnits: entry.sourceUnits || "metric",
    isGmt: entry.isGmt !== false,
    includeNow,
    mode,
    maxDays: 14
  });
}

export async function fetchTidePreview(params, signal) {
  const {
    stationId,
    stationName,
    timezone = "America/New_York",
    units = "english",
    includeNow = true,
    mode = "all"
  } = params;

  const unitLabel = units === "metric" ? "m" : "ft";
  const cached = rawTideCache.get(stationId);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      model: buildClientTideModel(cached.predictions, {
        stationId,
        stationName,
        timezone,
        unitLabel,
        sourceUnits: cached.sourceUnits || "metric",
        isGmt: cached.isGmt !== false,
        includeNow,
        mode,
        maxDays: 14
      }),
      source: "cache",
      stale: Boolean(cached.stale)
    };
  }

  let pending = tideInFlight.get(stationId);
  if (!pending) {
    pending = fetchWithTimeout(`/api/tide?id=${encodeURIComponent(stationId)}`, 7500)
      .then((res) => {
        if (!res.ok) throw new Error(`Tide API HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!Array.isArray(data.predictions)) throw new Error("Unexpected tide response");
        const entry = {
          stationId,
          predictions: data.predictions,
          isGmt: data.isGmt !== false,
          sourceUnits: data.sourceUnits || "metric",
          stale: Boolean(data.stale),
          expiresAt: Date.now() + 30 * 60 * 1000,
          hardExpiresAt: Date.now() + 12 * 60 * 60 * 1000
        };
        setBoundedCache(rawTideCache, stationId, entry);
        saveState(TIDE_LS_KEY, entry);
        return entry;
      })
      .finally(() => tideInFlight.delete(stationId));
    tideInFlight.set(stationId, pending);
  }

  const entry = await pending;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  return {
    model: buildClientTideModel(entry.predictions, {
      stationId,
      stationName,
      timezone,
      unitLabel,
      sourceUnits: entry.sourceUnits || "metric",
      isGmt: entry.isGmt !== false,
      includeNow,
      mode,
      maxDays: 14
    }),
    source: "noaa",
    stale: entry.stale
  };
}

export async function copyTextToClipboard(text, fallbackInput = null) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      if (fallbackInput && fallbackInput.matches("input, textarea")) {
        fallbackInput.focus();
        fallbackInput.select();
        fallbackInput.setSelectionRange(0, 99999);
        if (document.execCommand("copy")) return true;
      }
    } catch {
      // Fall through
    }
    return false;
  }
}

export function wireCopyButtons() {
  const timers = new WeakMap();
  let lastMessage = "";

  function report(button, ok) {
    const statusEl = button.parentElement?.querySelector('[role="status"]');
    clearTimeout(timers.get(button));
    button.removeAttribute("data-copied");
    button.removeAttribute("data-failed");
    let message = ok ? "Copied" : "Copy failed";
    if (message === lastMessage) message += "\u00A0";
    lastMessage = message;
    if (statusEl) statusEl.textContent = "";
    void button.offsetWidth;
    button.setAttribute(ok ? "data-copied" : "data-failed", "");
    requestAnimationFrame(() => {
      if (statusEl) statusEl.textContent = message;
    });
    timers.set(button, setTimeout(() => {
      button.removeAttribute("data-copied");
      button.removeAttribute("data-failed");
      if (statusEl) statusEl.textContent = "";
    }, 2000));
  }

  async function copy(button, target) {
    const text = target.matches("input, textarea") ? target.value : target.innerText.trim();
    if (!text) return;
    const ok = await copyTextToClipboard(text, target);
    report(button, ok);
  }

  document.addEventListener("command", (event) => {
    if (event.command.startsWith("--copy")) {
      copy(event.source, event.target);
    }
  }, true);

  if (!("CommandEvent" in window)) {
    document.addEventListener("click", (event) => {
      if (event.defaultPrevented) return;
      const button = event.target.closest('button[command^="--copy"]');
      if (!button) return;
      const target = document.getElementById(button.getAttribute("commandfor"));
      if (target) copy(button, target);
    });
  }
}

export function loadSavedState(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
    return null;
  }
}

export function saveState(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Evict large SWR caches if storage quota is tight so small user prefs still persist
    try {
      localStorage.removeItem(WEATHER_LS_KEY);
      localStorage.removeItem(TIDE_LS_KEY);
      localStorage.removeItem("sunblock_weather_swr_v1");
      localStorage.removeItem("sunblock_tide_swr_v1");
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Private mode or storage disabled
    }
  }
}
