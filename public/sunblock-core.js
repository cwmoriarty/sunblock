// Browser-only geolocation, search, NOAA station lookup, localStorage SWR cache, and UI helpers.
// All forecast, NWS alert, AQI, and tide modeling lives in ./sunblock-engine.js (shared with worker.js).

import {
  WMO_INFO,
  addDaysToDateKey,
  aqiCategory,
  buildTideModel,
  buildWeatherModel,
  compassDirection,
  convertMetricForecastToImperial,
  formatLocalClock,
  isUsCoordinates,
  noaaStationToTimeZone
} from "./sunblock-engine.js";

export {
  WMO_INFO,
  addDaysToDateKey,
  aqiCategory,
  compassDirection,
  convertMetricForecastToImperial,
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

const STATE_BOUNDS = {
  ND: { minLat: 45.9, maxLat: 49.0, minLon: -104.1, maxLon: -96.5 },
  MA: { minLat: 41.2, maxLat: 42.9, minLon: -73.5, maxLon: -69.9 },
  NH: { minLat: 42.7, maxLat: 45.3, minLon: -72.6, maxLon: -70.7 },
  VT: { minLat: 42.7, maxLat: 45.0, minLon: -73.4, maxLon: -71.5 },
  ME: { minLat: 43.0, maxLat: 47.5, minLon: -71.1, maxLon: -66.9 },
  RI: { minLat: 41.1, maxLat: 42.0, minLon: -71.9, maxLon: -71.1 },
  CT: { minLat: 40.9, maxLat: 42.1, minLon: -73.7, maxLon: -71.8 }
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

export function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function selectConsensusCluster(valid) {
  const precise = valid.filter((v) => !(v.accuracy > 500));
  const pool = precise.length > 0 ? precise : valid;
  if (pool.length <= 1) return pool;
  if (pool.length === 2) {
    return earthDistanceKm(pool[0].lat, pool[0].lon, pool[1].lat, pool[1].lon) <= 250 ? pool : [pool[0]];
  }
  const medLat = median(pool.map((v) => v.lat));
  const medLon = median(pool.map((v) => v.lon));
  const inliers = pool.filter((v) => earthDistanceKm(v.lat, v.lon, medLat, medLon) <= 250);
  if (inliers.length > 0) return inliers;

  let bestCluster = [pool[0]];
  for (const candidate of pool) {
    const neighbors = pool.filter((v) => earthDistanceKm(v.lat, v.lon, candidate.lat, candidate.lon) <= 250);
    if (neighbors.length > bestCluster.length) bestCluster = neighbors;
  }
  return bestCluster;
}

function fetchWithTimeout(url, timeoutMs = 3000, externalSignal) {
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

function isStateCoordinateMismatch(stateAbbr, lat, lon) {
  if (!stateAbbr || !STATE_BOUNDS[stateAbbr]) return false;
  const b = STATE_BOUNDS[stateAbbr];
  return lat < b.minLat || lat > b.maxLat || lon < b.minLon || lon > b.maxLon;
}

const REV_GEO_LS_KEY = "sunblock_revgeo_v1";

export async function reverseGeocodeCoords(lat, lon) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cachedMap = loadSavedState(REV_GEO_LS_KEY) || {};
  const cached = cachedMap[key];
  if (cached && cached.expiresAt > Date.now() && cached.name) {
    return { name: cached.name, lat, lon, country: cached.country || "US" };
  }

  const persist = (result) => {
    const next = { ...cachedMap, [key]: { name: result.name, country: result.country, expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000 } };
    const keys = Object.keys(next);
    if (keys.length > 24) delete next[keys[0]];
    saveState(REV_GEO_LS_KEY, next);
    return result;
  };

  try {
    const bdcRes = await fetchWithTimeout(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&localityLanguage=en`,
      4000
    );
    if (bdcRes.ok) {
      const bdc = await bdcRes.json();
      const city = bdc.city || bdc.locality || bdc.principalSubdivision || "";
      const country = (bdc.countryCode || "US").toUpperCase();
      const isoSub = bdc.principalSubdivisionCode ? bdc.principalSubdivisionCode.split("-")[1] : "";
      const stateAbbr = formatRegionCode(bdc.principalSubdivision, isoSub, country);
      if (city) {
        const label = stateAbbr && stateAbbr !== city ? `${city}, ${stateAbbr}` : city;
        return persist({ name: label, lat, lon, country });
      }
    }
  } catch {
    // Fall through to Nominatim
  }

  const res = await fetchWithTimeout(
    `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`,
    5000
  );
  if (!res.ok) throw new Error(`Reverse geocode failed: ${res.status}`);
  const geoData = await res.json();
  const addr = geoData.address || {};
  const city = addr.city || addr.town || addr.village || addr.municipality || addr.hamlet || addr.suburb || addr.county || "Your Location";
  const country = addr.country_code ? addr.country_code.toUpperCase() : "US";
  const isoState = addr["ISO3166-2-lvl4"] ? addr["ISO3166-2-lvl4"].split("-")[1] : "";
  const stateAbbr = formatRegionCode(addr.state, isoState || addr.state_code, country);
  const label = stateAbbr ? `${city}, ${stateAbbr}` : city;
  return persist({ name: label, lat, lon, country });
}

export async function detectIpLocation() {
  const quorumAbort = new AbortController();
  const providers = [
    async () => {
      const res = await fetchWithTimeout("https://ipinfo.io/json", 2000, quorumAbort.signal);
      if (!res.ok) throw new Error("ipinfo.io failed");
      const data = await res.json();
      const [latStr, lonStr] = (data?.loc || "").split(",");
      return {
        lat: Number.parseFloat(latStr),
        lon: Number.parseFloat(lonStr),
        city: data?.city || "",
        region: data?.region || "",
        country: (data?.country || "US").toUpperCase()
      };
    },
    async () => {
      const res = await fetchWithTimeout("https://hackmyip.com/api/ip", 2000, quorumAbort.signal);
      if (!res.ok) throw new Error("HackMyIP failed");
      const data = await res.json();
      const loc = data?.data?.location;
      return {
        lat: Number.parseFloat(loc?.latitude),
        lon: Number.parseFloat(loc?.longitude),
        city: loc?.city || "",
        region: loc?.region || "",
        country: (loc?.country || "US").toUpperCase()
      };
    },
    async () => {
      const res = await fetchWithTimeout("https://ipwho.is/", 2000, quorumAbort.signal);
      if (!res.ok) throw new Error("ipwho.is failed");
      const data = await res.json();
      if (!data?.success) throw new Error("ipwho.is unsuccessful");
      return {
        lat: Number.parseFloat(data.latitude),
        lon: Number.parseFloat(data.longitude),
        city: data.city || "",
        region: data.region || "",
        region_code: data.region_code || "",
        country: (data.country_code || "US").toUpperCase()
      };
    },
    async () => {
      const res = await fetchWithTimeout("https://get.geojs.io/v1/ip/geo.json", 2000, quorumAbort.signal);
      if (!res.ok) throw new Error("GeoJS failed");
      const data = await res.json();
      return {
        lat: Number.parseFloat(data?.latitude),
        lon: Number.parseFloat(data?.longitude),
        city: data?.city || "",
        region: data?.region || "",
        accuracy: typeof data?.accuracy === "number" ? data.accuracy : undefined,
        country: (data?.country_code || "US").toUpperCase()
      };
    }
  ];

  const valid = await new Promise((resolve) => {
    const collected = [];
    let settledCount = 0;
    let done = false;
    let graceTimer = null;

    const finish = () => {
      if (done) return;
      done = true;
      if (graceTimer) clearTimeout(graceTimer);
      quorumAbort.abort();
      resolve(collected);
    };

    const hasAgreement = () => {
      const precise = collected.filter((v) => !(v.accuracy > 500));
      if (precise.length < 2) return false;
      for (let i = 0; i < precise.length; i++) {
        for (let j = i + 1; j < precise.length; j++) {
          if (earthDistanceKm(precise[i].lat, precise[i].lon, precise[j].lat, precise[j].lon) <= 250) {
            return true;
          }
        }
      }
      return false;
    };

    for (const runProvider of providers) {
      runProvider()
        .then((val) => {
          if (done) return;
          if (Number.isFinite(val?.lat) && Number.isFinite(val?.lon)) {
            collected.push(val);
            if (hasAgreement()) {
              finish();
              return;
            }
            if (!graceTimer) {
              graceTimer = setTimeout(finish, 450);
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          settledCount++;
          if (settledCount >= providers.length) finish();
        });
    }
  });

  if (valid.length === 0) {
    throw new Error("All IP geolocation providers failed");
  }

  const cluster = selectConsensusCluster(valid);
  const avgLat = cluster.reduce((sum, item) => sum + item.lat, 0) / cluster.length;
  const avgLon = cluster.reduce((sum, item) => sum + item.lon, 0) / cluster.length;
  const best = cluster.find((item) => item.city && item.region) || cluster.find((item) => item.city) || cluster[0];

  const city = best.city || "Your Location";
  const country = best.country || "US";
  const stateAbbr = formatRegionCode(best.region, best.region_code, country);

  const isGenericNewEngland = city.toLowerCase().includes("new england") || (best.region || "").toLowerCase().includes("new england");
  const isNorthDakotaMismatch = (stateAbbr === "ND" || city.toLowerCase() === "new england") && avgLon > -85;
  const isCoordMismatch = isStateCoordinateMismatch(stateAbbr, avgLat, avgLon);

  if (isGenericNewEngland || isNorthDakotaMismatch || isCoordMismatch) {
    try {
      const verified = await reverseGeocodeCoords(avgLat, avgLon);
      if (verified.name && !verified.name.toLowerCase().includes("new england")) {
        return verified;
      }
    } catch {
      // Keep consensus metadata
    }
  }

  return {
    name: stateAbbr ? `${city}, ${stateAbbr}` : city,
    lat: avgLat,
    lon: avgLon,
    country
  };
}

export async function searchLocations(query, signal) {
  const trimmed = (query || "").trim();
  if (trimmed.length < 2) return [];

  if (/^\d{5}$/.test(trimmed)) {
    try {
      const zipRes = await fetchWithTimeout(`https://api.zippopotam.us/us/${trimmed}`, 4000, signal);
      if (zipRes.ok) {
        const zipData = await zipRes.json();
        return (zipData.places || []).map((place) => {
          const state = place["state abbreviation"] || US_STATES[place.state] || place.state || "";
          const name = state ? `${place["place name"]}, ${state}` : place["place name"];
          return {
            name,
            subtitle: `ZIP ${trimmed} · United States`,
            lat: Number.parseFloat(place.latitude),
            lon: Number.parseFloat(place.longitude),
            country: "US"
          };
        }).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
      }
    } catch (err) {
      if (err.name === "AbortError") throw err;
    }
  }

  const omUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=6&language=en&format=json`;
  const res = await fetchWithTimeout(omUrl, 4000, signal);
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
  const qs = new URLSearchParams({
    url: httpsFeedUrl,
    name: calendarName
  });
  return `https://outlook.live.com/calendar/0/addfromweb?${qs.toString()}`;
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

// Bounded caches + localStorage SWR + single-metric fetch so °F <-> °C and reloads run in <1 ms.
const MAX_CLIENT_CACHE = 32;
const WEATHER_LS_KEY = "sunblock_weather_swr_v1";
const rawWeatherCache = new Map();
const rawAqiCache = new Map();
const rawNwsCache = new Map();
const weatherInFlight = new Map();
const aqiInFlight = new Map();
const nwsInFlight = new Map();

function setBoundedCache(map, key, value) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= MAX_CLIENT_CACHE) map.delete(map.keys().next().value);
  map.set(key, value);
}

export function getCachedWeatherPreview(params) {
  const { lat, lon, units, minUV = 3, includeAqi = false, includeAlerts = true, includeNow = true, includePrecip = true, includeWind = false, includeSun = false } = params;
  const gridKey = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  const mem = rawWeatherCache.get(gridKey);
  let metricData = mem && mem.hardExpiresAt > Date.now() ? mem.data : null;
  if (!metricData) {
    const saved = loadSavedState(WEATHER_LS_KEY);
    if (saved && saved.key === gridKey && saved.hardExpiresAt > Date.now() && saved.data?.hourly) {
      metricData = saved.data;
      setBoundedCache(rawWeatherCache, gridKey, saved);
    }
  }
  if (!metricData) return null;
  const forecastData = units === "C" ? metricData : convertMetricForecastToImperial(metricData);
  const aqiData = includeAqi ? (rawAqiCache.get(gridKey)?.data || null) : null;
  const alertsData = includeAlerts ? (rawNwsCache.get(gridKey)?.data || null) : null;
  return buildClientWeatherModel(forecastData, {
    latitude: lat,
    longitude: lon,
    minUV,
    includeAqi,
    aqiData,
    alertsData,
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

  const gridLat = lat.toFixed(1);
  const gridLon = lon.toFixed(1);
  const gridKey = `${gridLat},${gridLon}`;

  const getWeather = async () => {
    const cached = rawWeatherCache.get(gridKey);
    if (cached && cached.expiresAt > Date.now()) return { data: cached.data, source: "cache" };
    let pending = weatherInFlight.get(gridKey);
    if (!pending) {
      const omUrl = `https://api.open-meteo.com/v1/forecast?latitude=${gridLat}&longitude=${gridLon}&forecast_days=14&current=temperature_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_gusts_10m&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,is_day,uv_index,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m&daily=sunrise,sunset,precipitation_sum,precipitation_probability_max&wind_speed_unit=kmh&precipitation_unit=mm&timezone=auto`;
      pending = fetchWithTimeout(omUrl, 6500)
        .then((res) => {
          if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
          return res.json();
        })
        .then((data) => {
          const entry = { key: gridKey, data, expiresAt: Date.now() + 15 * 60 * 1000, hardExpiresAt: Date.now() + 6 * 60 * 60 * 1000 };
          setBoundedCache(rawWeatherCache, gridKey, entry);
          saveState(WEATHER_LS_KEY, entry);
          return data;
        })
        .finally(() => weatherInFlight.delete(gridKey));
      weatherInFlight.set(gridKey, pending);
    }
    const data = await pending;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return { data, source: "open-meteo" };
  };

  const getAqi = async () => {
    if (!includeAqi) return null;
    const cached = rawAqiCache.get(gridKey);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    let pending = aqiInFlight.get(gridKey);
    if (!pending) {
      const aqiUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${gridLat}&longitude=${gridLon}&forecast_days=7&hourly=us_aqi,pm2_5&timezone=auto`;
      pending = fetchWithTimeout(aqiUrl, 5000)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data) setBoundedCache(rawAqiCache, gridKey, { data, expiresAt: Date.now() + 30 * 60 * 1000 });
          return data;
        })
        .catch(() => null)
        .finally(() => aqiInFlight.delete(gridKey));
      aqiInFlight.set(gridKey, pending);
    }
    const data = await pending;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return data;
  };

  const getNwsAlerts = async () => {
    if (!includeAlerts || !isUsCoordinates(lat, lon)) return null;
    const cached = rawNwsCache.get(gridKey);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    let pending = nwsInFlight.get(gridKey);
    if (!pending) {
      const nwsUrl = `https://api.weather.gov/alerts/active?point=${gridLat},${gridLon}`;
      pending = fetchWithTimeout(nwsUrl, 3000)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data) setBoundedCache(rawNwsCache, gridKey, { data, expiresAt: Date.now() + 15 * 60 * 1000 });
          return data;
        })
        .catch(() => null)
        .finally(() => nwsInFlight.delete(gridKey));
      nwsInFlight.set(gridKey, pending);
    }
    const data = await pending;
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return data;
  };

  const [{ data: metricData, source }, aqiData, alertsData] = await Promise.all([getWeather(), getAqi(), getNwsAlerts()]);
  const forecastData = units === "C" ? metricData : convertMetricForecastToImperial(metricData);

  const model = buildClientWeatherModel(forecastData, {
    latitude: lat,
    longitude: lon,
    minUV,
    includeAqi,
    aqiData,
    alertsData,
    includeNow,
    includePrecip,
    includeWind,
    includeSun,
    maxDays: 14
  });
  return { model, source };
}

// NOAA Tide Stations & Predictions helpers (compact 7-day localStorage cache).
const STATIONS_LS_KEY = "sunblock_noaa_stations_v2";
const STATIONS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let noaaStationsCache = null;
let noaaStationsPromise = null;

function hydrateCompactStations(tuples) {
  return tuples.map(([id, name, state, lat, lon, tzCorr]) => ({
    id,
    name,
    state,
    lat,
    lon,
    tz: noaaStationToTimeZone(state, tzCorr)
  }));
}

export async function fetchNoaaTideStations() {
  if (noaaStationsCache) return noaaStationsCache;

  const saved = loadSavedState(STATIONS_LS_KEY);
  if (saved && saved.expiresAt > Date.now() && Array.isArray(saved.t) && saved.t.length > 100) {
    noaaStationsCache = hydrateCompactStations(saved.t);
    return noaaStationsCache;
  }

  if (!noaaStationsPromise) {
    noaaStationsPromise = fetchWithTimeout(
      "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions",
      10000
    )
      .then((res) => {
        if (!res.ok) throw new Error(`NOAA stations HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        const tuples = [];
        for (const s of data.stations || []) {
          const id = String(s.id || "").trim();
          const name = String(s.name || "").trim();
          const state = String(s.state || "").trim();
          const lat = Number.parseFloat(s.lat);
          const lon = Number.parseFloat(s.lng);
          const tzCorr = Number.isFinite(Number(s.timezonecorr)) ? Number(s.timezonecorr) : -5;
          if (id && name && Number.isFinite(lat) && Number.isFinite(lon)) {
            tuples.push([id, name, state, Number(lat.toFixed(4)), Number(lon.toFixed(4)), tzCorr]);
          }
        }
        saveState(STATIONS_LS_KEY, { expiresAt: Date.now() + STATIONS_TTL_MS, t: tuples });
        noaaStationsCache = hydrateCompactStations(tuples);
        return noaaStationsCache;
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

const TIDE_LS_KEY = "sunblock_tide_swr_v1";
const rawTideCache = new Map();
const tideInFlight = new Map();

export function getCachedTidePreview(params) {
  const { stationId, stationName, timezone = "America/New_York", units = "english", includeNow = true, mode = "all" } = params;
  const noaaUnits = units === "metric" ? "metric" : "english";
  const unitLabel = noaaUnits === "metric" ? "m" : "ft";
  const rawKey = `${stationId},${noaaUnits}`;
  const mem = rawTideCache.get(rawKey);
  let preds = mem && mem.hardExpiresAt > Date.now() ? mem.predictions : null;
  if (!preds) {
    const saved = loadSavedState(TIDE_LS_KEY);
    if (saved && saved.key === rawKey && saved.hardExpiresAt > Date.now() && Array.isArray(saved.predictions)) {
      preds = saved.predictions;
      setBoundedCache(rawTideCache, rawKey, saved);
    }
  }
  if (!preds) return null;
  return buildClientTideModel(preds, { stationId, stationName, timezone, unitLabel, includeNow, mode, maxDays: 14 });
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

  const noaaUnits = units === "metric" ? "metric" : "english";
  const unitLabel = noaaUnits === "metric" ? "m" : "ft";
  const rawKey = `${stationId},${noaaUnits}`;
  const cached = rawTideCache.get(rawKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      model: buildClientTideModel(cached.predictions, {
        stationId,
        stationName,
        timezone,
        unitLabel,
        includeNow,
        mode,
        maxDays: 14
      }),
      source: "cache"
    };
  }

  let pending = tideInFlight.get(rawKey);
  if (!pending) {
    const tzToday = getCurrentTimeInTimezone(timezone).dateKey;
    const beginDate = addDaysToDateKey(tzToday, -1).replace(/-/g, "");
    const endDate = addDaysToDateKey(tzToday, 15).replace(/-/g, "");
    const url = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&begin_date=${beginDate}&end_date=${endDate}&datum=MLLW&station=${encodeURIComponent(stationId)}&time_zone=lst_ldt&units=${noaaUnits}&interval=hilo&application=Sunblock.app&format=json`;
    pending = fetchWithTimeout(url, 7000)
      .then((res) => {
        if (!res.ok) throw new Error(`NOAA tide HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (data.error) throw new Error(data.error.message || "NOAA station error");
        if (!Array.isArray(data.predictions)) throw new Error("Unexpected NOAA response");
        const entry = { key: rawKey, predictions: data.predictions, expiresAt: Date.now() + 30 * 60 * 1000, hardExpiresAt: Date.now() + 12 * 60 * 60 * 1000 };
        setBoundedCache(rawTideCache, rawKey, entry);
        saveState(TIDE_LS_KEY, entry);
        return data.predictions;
      })
      .finally(() => tideInFlight.delete(rawKey));
    tideInFlight.set(rawKey, pending);
  }

  const predictions = await pending;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  const model = buildClientTideModel(predictions, {
    stationId,
    stationName,
    timezone,
    unitLabel,
    includeNow,
    mode,
    maxDays: 14
  });
  return { model, source: "noaa" };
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
    try {
      await navigator.clipboard.writeText(text);
      report(button, true);
    } catch {
      try {
        if (target.matches("input, textarea")) {
          target.focus();
          target.select();
          if (document.execCommand("copy")) {
            report(button, true);
            return;
          }
        }
      } catch {
        // Fall through to report failure
      }
      report(button, false);
    }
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
    return null;
  }
}

export function saveState(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage quota or private mode
  }
}
