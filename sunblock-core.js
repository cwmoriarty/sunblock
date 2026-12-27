// Shared client utilities for Sunblock Weather and Sunblock Tide.
// Zero dependencies, cached via Firebase Hosting headers.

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

export const WMO_INFO = {
  0: { emoji: "☀️", label: "Clear sky" },
  1: { emoji: "🌤️", label: "Mainly clear" },
  2: { emoji: "⛅", label: "Partly cloudy" },
  3: { emoji: "☁️", label: "Overcast" },
  45: { emoji: "🌫️", label: "Fog" },
  48: { emoji: "🌫️", label: "Rime fog" },
  51: { emoji: "🌧️", label: "Light drizzle" },
  53: { emoji: "🌧️", label: "Drizzle" },
  55: { emoji: "🌧️", label: "Dense drizzle" },
  56: { emoji: "🌧️", label: "Freezing drizzle" },
  57: { emoji: "🌧️", label: "Heavy freezing drizzle" },
  61: { emoji: "☔", label: "Light rain" },
  63: { emoji: "☔", label: "Rain" },
  65: { emoji: "☔", label: "Heavy rain" },
  66: { emoji: "🌧️", label: "Freezing rain" },
  67: { emoji: "🌧️", label: "Heavy freezing rain" },
  71: { emoji: "❄️", label: "Light snow" },
  73: { emoji: "❄️", label: "Snow" },
  75: { emoji: "❄️", label: "Heavy snow" },
  77: { emoji: "❄️", label: "Snow grains" },
  80: { emoji: "☔", label: "Light showers" },
  81: { emoji: "☔", label: "Rain showers" },
  82: { emoji: "🌧️", label: "Heavy showers" },
  85: { emoji: "❄️", label: "Snow showers" },
  86: { emoji: "❄️", label: "Heavy snow showers" },
  95: { emoji: "⛈️", label: "Thunderstorm" },
  96: { emoji: "⛈️", label: "Thunderstorm with hail" },
  99: { emoji: "⛈️", label: "Severe thunderstorm" }
};

export function earthDistanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => deg * (Math.PI / 180);
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  // Wrap longitude delta to [-180, 180] so distances across the antimeridian stay accurate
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

  // Primary: BigDataCloud client-side reverse geocoder (built for browser apps, no 1 req/s Nominatim cap)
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

  // Fast quorum: resolve as soon as 2 providers agree within 250 km, or 450 ms after the
  // first valid provider responds, aborting slow/blocked providers so first-visit load never stalls.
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

// Fast location search via Open-Meteo Geocoding API (+ Zippopotam for 5-digit US ZIP codes).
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

export function formatClockFromIso(isoStr) {
  if (typeof isoStr !== "string") return "";
  const match = isoStr.match(/[T ](\d{2}):(\d{2})/);
  if (!match) return "";
  const h24 = parseInt(match[1], 10);
  const m = match[2];
  return `${h24 % 12 || 12}:${m} ${h24 >= 12 ? "PM" : "AM"}`;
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

export function addDaysToDateKey(dateKey, offsetDays) {
  const d = parseLocalDateKey(dateKey);
  if (!d) return dateKey;
  d.setDate(d.getDate() + offsetDays);
  return formatLocalDateKey(d);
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

export function noaaStationToTimeZone(state, timezonecorr) {
  const st = String(state ?? "").trim().toUpperCase();
  const offset = Number(timezonecorr);
  if (st === "AK" && offset === -10) return "America/Adak";
  if (st === "HI") return "Pacific/Honolulu";
  if (st === "AK") return "America/Anchorage";
  if (st === "AZ") return "America/Phoenix";
  if (st === "PR" || st === "VI") return "America/Puerto_Rico";
  if (st === "GU" || st === "MP") return "Pacific/Guam";
  if (st === "AS") return "Pacific/Pago_Pago";
  if (offset === -11) return "Pacific/Pago_Pago";
  if (offset === -10) return "Pacific/Honolulu";
  if (offset === -9) return "America/Anchorage";
  if (offset === -8) return "America/Los_Angeles";
  if (offset === -7) return "America/Denver";
  if (offset === -6) return "America/Chicago";
  if (offset === -5) return "America/New_York";
  if (offset === -4) return "Atlantic/Bermuda";
  if (offset === 10) return "Pacific/Guam";
  if (offset === 12) return "Pacific/Wake";
  if (st === "CA" || st === "OR" || st === "WA") return "America/Los_Angeles";
  if (st === "TX" || st === "LA" || st === "MS" || st === "AL") return "America/Chicago";
  return "America/New_York";
}

export function buildOutlookSubscribeUrl(httpsFeedUrl, calendarName) {
  const qs = new URLSearchParams({
    url: httpsFeedUrl,
    name: calendarName
  });
  return `https://outlook.live.com/calendar/0/addfromweb?${qs.toString()}`;
}

export function aqiCategory(aqi) {
  if (aqi >= 301) return { short: "Hazardous", full: "Hazardous" };
  if (aqi >= 201) return { short: "Very unhealthy", full: "Very unhealthy" };
  if (aqi >= 151) return { short: "Unhealthy", full: "Unhealthy" };
  if (aqi >= 101) return { short: "Sensitive groups", full: "Unhealthy for sensitive groups" };
  if (aqi >= 51) return { short: "Moderate", full: "Moderate" };
  return { short: "Good", full: "Good" };
}

export function compassDirection(deg) {
  if (!Number.isFinite(deg)) return "";
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

function uvCategory(uv) {
  if (uv >= 11) return "Extreme";
  if (uv >= 8) return "Very high";
  if (uv >= 6) return "High";
  if (uv >= 3) return "Moderate";
  return "Low";
}

function cleanZero(n) {
  return Object.is(n, -0) || n === 0 ? 0 : n;
}

function isUsCoordinates(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= 17 && lat <= 72 && lon >= -180 && lon <= -64;
}

function wmoji(code, isDay = 1) {
  if (Number(isDay) === 0) {
    if (code === 0 || code === 1) return "🌙";
    if (code === 2) return "☁️";
  }
  return WMO_INFO[code]?.emoji || "";
}

function wmoLabel(code, isDay = 1) {
  if (Number(isDay) === 0 && code === 0) return "Clear night";
  return WMO_INFO[code]?.label || "Forecast";
}

function compactClock(clockStr) {
  return String(clockStr || "").replace(" AM", "a").replace(" PM", "p");
}

function formatDaylightDuration(sunriseIso, sunsetIso) {
  if (typeof sunriseIso !== "string" || typeof sunsetIso !== "string") return "";
  const m1 = sunriseIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  const m2 = sunsetIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m1 || !m2) return "";
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]), Number(m1[4]), Number(m1[5]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]), Number(m2[4]), Number(m2[5]));
  let mins = Math.round((t2 - t1) / 60000);
  if (mins < 0) mins += 1440;
  if (mins <= 0 || mins >= 1440) return "";
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m`;
}

const NWS_SEVERITY_RANK = { Extreme: 3, Severe: 2, Moderate: 1 };

function formatDateInTimezoneIso(dateObj, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).formatToParts(dateObj);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const h = String(Number(map.hour) % 24).padStart(2, "0");
    if (map.year && map.month && map.day) {
      return `${map.year}-${map.month}-${map.day}T${h}:${map.minute}`;
    }
  } catch {
    // Fallback below
  }
  return dateObj.toISOString().slice(0, 16);
}

function normalizeClientNwsAlerts(alertData, timeZone) {
  const features = Array.isArray(alertData?.features) ? alertData.features : [];
  const seen = new Set();
  const candidates = [];

  for (const f of features) {
    const p = f?.properties;
    if (!p || !p.event) continue;
    if (p.status && p.status !== "Actual") continue;
    const rank = NWS_SEVERITY_RANK[p.severity] || 0;
    if (rank <= 0) continue;
    const eventName = String(p.event).replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);
    if (!eventName || seen.has(eventName)) continue;

    const startDate = new Date(p.onset || p.effective || "");
    const endDate = new Date(p.ends || p.expires || "");
    if (!Number.isFinite(startDate.getTime())) continue;
    const endMs = Number.isFinite(endDate.getTime()) && endDate.getTime() > startDate.getTime()
      ? endDate.getTime()
      : startDate.getTime() + 3600000;

    seen.add(eventName);
    const isoStart = formatDateInTimezoneIso(startDate, timeZone);
    const isoEnd = formatDateInTimezoneIso(new Date(endMs), timeZone);
    const headline = String(p.headline || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 220);
    const instruction = String(p.instruction || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 260);
    const sender = String(p.senderName || "National Weather Service").replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);

    candidates.push({
      rank,
      event: {
        kind: "alert",
        isoStart,
        isoEnd,
        summary: `⚠️ ${eventName}`,
        description: [`${p.severity} · ${headline || eventName}`, instruction, `Source: ${sender} (NOAA/NWS)`].filter(Boolean).join("\n"),
        severity: p.severity,
        condition: eventName
      }
    });
  }

  return candidates
    .sort((a, b) => b.rank - a.rank || a.event.isoStart.localeCompare(b.event.isoStart))
    .slice(0, 3)
    .map((c) => c.event);
}

function formatCompactHour(isoStr) {
  if (typeof isoStr !== "string") return "";
  const m = isoStr.match(/T(\d{2}):/);
  if (!m) return "";
  const h24 = parseInt(m[1], 10);
  return `${String(h24 % 12 || 12).padStart(2, " ")} ${h24 >= 12 ? "PM" : "AM"}`;
}

export function convertMetricForecastToImperial(metricData) {
  const cToF = (v) => (Number.isFinite(v) ? (v * 9) / 5 + 32 : v);
  const kmhToMph = (v) => (Number.isFinite(v) ? v * 0.621371 : v);
  const mmToIn = (v) => (Number.isFinite(v) ? v / 25.4 : v);
  const mapArr = (arr, fn) => (Array.isArray(arr) ? arr.map(fn) : arr);

  const cur = metricData.current
    ? {
        ...metricData.current,
        temperature_2m: cToF(metricData.current.temperature_2m),
        apparent_temperature: cToF(metricData.current.apparent_temperature),
        wind_speed_10m: kmhToMph(metricData.current.wind_speed_10m),
        wind_gusts_10m: kmhToMph(metricData.current.wind_gusts_10m)
      }
    : undefined;

  const h = metricData.hourly || {};
  const d = metricData.daily || {};
  return {
    ...metricData,
    current_units: { ...(metricData.current_units || {}), temperature_2m: "°F", apparent_temperature: "°F", wind_speed_10m: "mph", wind_gusts_10m: "mph" },
    hourly_units: { ...(metricData.hourly_units || {}), temperature_2m: "°F", apparent_temperature: "°F", wind_speed_10m: "mph", wind_gusts_10m: "mph", precipitation: "in" },
    daily_units: { ...(metricData.daily_units || {}), precipitation_sum: "in" },
    current: cur,
    hourly: {
      ...h,
      temperature_2m: mapArr(h.temperature_2m, cToF),
      apparent_temperature: mapArr(h.apparent_temperature, cToF),
      wind_speed_10m: mapArr(h.wind_speed_10m, kmhToMph),
      wind_gusts_10m: mapArr(h.wind_gusts_10m, kmhToMph),
      precipitation: mapArr(h.precipitation, mmToIn)
    },
    daily: { ...d, precipitation_sum: mapArr(d.precipitation_sum, mmToIn) }
  };
}

function findBestOutdoorWindow(indices, hourly, windThreshold, tempUnit) {
  const scored = [];
  for (const i of indices) {
    if (Number(hourly.is_day?.[i]) !== 1) continue;
    const temp = hourly.temperature_2m?.[i];
    if (!Number.isFinite(temp)) continue;
    const pProb = Number(hourly.precipitation_probability?.[i] ?? 0);
    const pAmt = Number(hourly.precipitation?.[i] ?? 0);
    const wind = Number(hourly.wind_speed_10m?.[i] ?? 0);
    if (pProb >= 35 || pAmt > 0) continue;
    const idealTemp = tempUnit === "°C" ? 21 : 70;
    const tempPenalty = Math.abs(temp - idealTemp) * (tempUnit === "°C" ? 1.8 : 1);
    const windPenalty = wind >= windThreshold ? 25 : wind * 0.5;
    scored.push({ i, temp, score: 100 - tempPenalty - windPenalty - pProb * 0.4, code: hourly.weather_code?.[i] });
  }
  if (scored.length < 2) return "";
  let bestStart = 0;
  let bestLen = 2;
  let bestAvg = -Infinity;
  for (let s = 0; s < scored.length; s++) {
    for (const len of [3, 2]) {
      if (s + len > scored.length) continue;
      if (scored[s + len - 1].i - scored[s].i !== len - 1) continue;
      let sum = 0;
      for (let k = s; k < s + len; k++) sum += scored[k].score;
      const avg = sum / len + (len === 3 ? 2 : 0);
      if (avg > bestAvg) { bestAvg = avg; bestStart = s; bestLen = len; }
    }
  }
  if (!Number.isFinite(bestAvg)) return "";
  const slice = scored.slice(bestStart, bestStart + bestLen);
  const startClock = formatClockFromIso(hourly.time[slice[0].i]);
  const endIdx = slice[slice.length - 1].i + 1;
  const endClock = hourly.time[endIdx] ? formatClockFromIso(hourly.time[endIdx]) : formatClockFromIso(hourly.time[slice[slice.length - 1].i]);
  const minT = cleanZero(Math.round(Math.min(...slice.map((x) => x.temp))));
  const maxT = cleanZero(Math.round(Math.max(...slice.map((x) => x.temp))));
  const sunnyHours = slice.filter((x) => x.code === 0 || x.code === 1).length;
  const skyWord = sunnyHours >= Math.ceil(slice.length / 2) ? "sunny" : "dry";
  return `${startClock} – ${endClock} (${minT === maxT ? `${maxT}${tempUnit}` : `${minT}–${maxT}${tempUnit}`}, ${skyWord})`;
}

// DST-safe 14-day weather model builder matching functions/sunblock.js
export function buildClientWeatherModel(forecastData, options = {}) {
  const {
    minUV = 3,
    includeAqi = false,
    aqiData = null,
    alertsData = null,
    includeNow = true,
    includePrecip = true,
    includeWind = false,
    includeSun = false,
    maxDays = 14
  } = options;

  const tz = forecastData.timezone || "UTC";
  const tempUnit = forecastData.current_units?.temperature_2m || "°F";
  const rawWindUnit = forecastData.current_units?.wind_speed_10m || "mph";
  const windUnit = rawWindUnit === "mp/h" ? "mph" : rawWindUnit;
  const precipUnit = forecastData.hourly_units?.precipitation || "in";
  const windThreshold = windUnit === "km/h" ? 32 : 20;
  const hourly = forecastData.hourly || {};
  const daily = forecastData.daily || {};
  const events = [];
  const dailySummary = [];

  if (includeNow && forecastData.current?.time) {
    const curTemp = cleanZero(Math.round(forecastData.current.temperature_2m));
    const code = forecastData.current.weather_code;
    const curIsDay = forecastData.current.is_day !== undefined ? Number(forecastData.current.is_day) : 1;
    const curEmoji = wmoji(code, curIsDay);
    const curLabel = wmoLabel(code, curIsDay);
    const feels = Number.isFinite(forecastData.current.apparent_temperature) ? cleanZero(Math.round(forecastData.current.apparent_temperature)) : null;
    const wind = Number.isFinite(forecastData.current.wind_speed_10m) ? Math.round(forecastData.current.wind_speed_10m) : null;
    const parts = [curLabel];
    if (feels !== null) parts.push(`Feels like ${feels}${tempUnit}`);
    if (wind !== null) parts.push(`Wind ${wind} ${windUnit}`);

    events.push({
      kind: "now",
      isoStart: forecastData.current.time,
      summary: `Now ${curTemp}${tempUnit} ${curEmoji}`.trim(),
      description: parts.join(" · "),
      temp: curTemp,
      feelsLike: feels,
      wind,
      windUnit,
      unit: tempUnit,
      condition: curLabel
    });
  }

  if (alertsData) {
    for (const alertEv of normalizeClientNwsAlerts(alertsData, tz)) {
      events.push(alertEv);
    }
  }

  const buckets = new Map();
  const times = hourly.time || [];
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (typeof t !== "string" || t.length < 10) continue;
    const dKey = t.slice(0, 10);
    let arr = buckets.get(dKey);
    if (!arr) {
      arr = [];
      buckets.set(dKey, arr);
    }
    arr.push(i);
  }

  const dailyIndexByDate = new Map();
  if (Array.isArray(daily.time)) {
    daily.time.forEach((dStr, idx) => dailyIndexByDate.set(dStr, idx));
  }

  const aqiByTime = new Map();
  if (aqiData && aqiData.hourly && Array.isArray(aqiData.hourly.time)) {
    const aTimes = aqiData.hourly.time;
    const aVals = aqiData.hourly.us_aqi || [];
    const pmVals = aqiData.hourly.pm2_5 || [];
    for (let k = 0; k < aTimes.length; k++) {
      const val = Number(aVals[k]);
      if (Number.isFinite(val)) {
        const pm = Number(pmVals[k]);
        aqiByTime.set(aTimes[k], { aqi: val, pm25: Number.isFinite(pm) ? pm : null });
      }
    }
  }

  const dateKeys = Array.from(buckets.keys()).slice(0, maxDays);

  for (let dayPos = 0; dayPos < dateKeys.length; dayPos++) {
    const dateIso = dateKeys[dayPos];
    const indices = buckets.get(dateIso);
    const dIdx = dailyIndexByDate.has(dateIso) ? dailyIndexByDate.get(dateIso) : dayPos;

    let maxTemp = -Infinity;
    let warmestIdx = indices[0];
    let minTemp = Infinity;
    let coldestIdx = indices[0];
    let foundTemps = false;
    let daylightCount = 0;
    for (const i of indices) {
      if (Number(hourly.is_day?.[i]) === 1 && Number.isFinite(hourly.temperature_2m?.[i])) {
        daylightCount++;
      }
    }
    const isPolarNight = daylightCount === 0;
    const isMidnightSun = daylightCount > 0 && daylightCount >= indices.length;
    const useWakingTemps = daylightCount < 6;
    let peakUv = 0;
    let peakUvIdx = -1;
    let peakPrecipProb = 0;
    let peakPrecipAmt = 0;
    let peakPrecipIdx = -1;
    let peakWindSpeed = 0;
    let peakWindGust = 0;
    let peakWindDir = "";
    let peakWindIdx = -1;
    let dayMaxWind = 0;
    let dayMaxGust = 0;
    let dayMaxWindDir = "";
    let peakAqi = -1;
    let peakPm25 = null;
    let peakAqiIdx = -1;
    let dayMaxAqi = -1;

    for (const i of indices) {
      const tStr = times[i];
      const temp = hourly.temperature_2m?.[i];
      const isDay = Number(hourly.is_day?.[i]) === 1;
      const hourMatch = typeof tStr === "string" ? tStr.match(/T(\d{2}):/) : null;
      const localHour = hourMatch ? parseInt(hourMatch[1], 10) : -1;
      const isWakingOrDay = isDay || (localHour >= 6 && localHour <= 21);

      const aqiEntry = aqiByTime.get(tStr);
      if (aqiEntry && aqiEntry.aqi > dayMaxAqi) {
        dayMaxAqi = aqiEntry.aqi;
      }

      if ((useWakingTemps ? isWakingOrDay : isDay) && Number.isFinite(temp)) {
        foundTemps = true;
        if (temp > maxTemp) { maxTemp = temp; warmestIdx = i; }
        if (temp < minTemp) { minTemp = temp; coldestIdx = i; }
      }

      if (isDay && Number.isFinite(temp)) {
        const uvVal = Number(hourly.uv_index?.[i] ?? 0);
        if (Number.isFinite(uvVal) && uvVal > peakUv) {
          peakUv = uvVal;
          peakUvIdx = i;
        }
      }

      if (isWakingOrDay) {
        const pProb = Number(hourly.precipitation_probability?.[i] ?? 0);
        const pAmt = Number(hourly.precipitation?.[i] ?? 0);
        if (pProb >= 45 && pAmt > 0 && (pProb > peakPrecipProb || (pProb === peakPrecipProb && pAmt > peakPrecipAmt))) {
          peakPrecipProb = pProb;
          peakPrecipAmt = pAmt;
          peakPrecipIdx = i;
        }

        const wSpd = Number(hourly.wind_speed_10m?.[i] ?? 0);
        const wGust = Number(hourly.wind_gusts_10m?.[i] ?? 0);
        const wDir = compassDirection(hourly.wind_direction_10m?.[i]);
        if (wSpd > dayMaxWind) { dayMaxWind = wSpd; dayMaxWindDir = wDir; }
        if (wGust > dayMaxGust) dayMaxGust = wGust;
        if (wSpd >= windThreshold && wSpd > peakWindSpeed) {
          peakWindSpeed = wSpd;
          peakWindGust = wGust;
          peakWindDir = wDir;
          peakWindIdx = i;
        }

        if (aqiEntry && aqiEntry.aqi > peakAqi) {
          peakAqi = aqiEntry.aqi;
          peakPm25 = aqiEntry.pm25;
          peakAqiIdx = i;
        }
      }
    }

    if (!foundTemps) {
      for (const i of indices) {
        const temp = hourly.temperature_2m?.[i];
        if (Number.isFinite(temp)) {
          foundTemps = true;
          if (temp > maxTemp) { maxTemp = temp; warmestIdx = i; }
          if (temp < minTemp) { minTemp = temp; coldestIdx = i; }
        }
      }
    }

    const sunriseIso = daily.sunrise?.[dIdx];
    const sunsetIso = daily.sunset?.[dIdx];
    const rawSunrise = formatClockFromIso(sunriseIso);
    const rawSunset = formatClockFromIso(sunsetIso);
    const hasSunTimes = Boolean(
      rawSunrise && rawSunset && sunriseIso !== sunsetIso && !isPolarNight && !isMidnightSun
    );
    const sunrise = hasSunTimes ? rawSunrise : "";
    const sunset = hasSunTimes ? rawSunset : "";
    const daylight = hasSunTimes ? formatDaylightDuration(sunriseIso, sunsetIso) : "";
    const roundedPeakUv = Math.round(peakUv);
    const dayPrecipSum = Number(daily.precipitation_sum?.[dIdx] ?? 0);
    const dayPrecipProbMax = Math.round(Number(daily.precipitation_probability_max?.[dIdx] ?? 0));
    const bestWindow = daylightCount > 0 ? findBestOutdoorWindow(indices, hourly, windThreshold, tempUnit) : "";

    let briefing = null;
    if (foundTemps) {
      const roundedMax = cleanZero(Math.round(maxTemp));
      const roundedMin = cleanZero(Math.round(minTemp));
      const warmCode = hourly.weather_code?.[warmestIdx];
      const warmIsDay = hourly.is_day?.[warmestIdx];
      const bannerEmoji = peakPrecipIdx >= 0
        ? (wmoji(hourly.weather_code?.[peakPrecipIdx], hourly.is_day?.[peakPrecipIdx]) || "☔")
        : (wmoji(warmCode, warmIsDay) || (isPolarNight ? "🌙" : "☀️"));
      const warmFeels = Number.isFinite(hourly.apparent_temperature?.[warmestIdx]) ? cleanZero(Math.round(hourly.apparent_temperature[warmestIdx])) : null;
      const coldFeels = Number.isFinite(hourly.apparent_temperature?.[coldestIdx]) ? cleanZero(Math.round(hourly.apparent_temperature[coldestIdx])) : null;
      const uvClock = peakUvIdx >= 0 ? formatClockFromIso(times[peakUvIdx]) : "";

      const outlookRows = [];
      for (const i of indices) {
        const tStr = times[i];
        const hm = typeof tStr === "string" ? tStr.match(/T(\d{2}):/) : null;
        const hr = hm ? parseInt(hm[1], 10) : -1;
        if (hr >= 8 && hr <= 20 && hr % 2 === 0 && Number.isFinite(hourly.temperature_2m?.[i])) {
          const tVal = cleanZero(Math.round(hourly.temperature_2m[i]));
          const em = wmoji(hourly.weather_code?.[i], hourly.is_day?.[i]) || "•";
          const pP = Math.round(Number(hourly.precipitation_probability?.[i] ?? 0));
          const wS = Math.round(Number(hourly.wind_speed_10m?.[i] ?? 0));
          outlookRows.push(`${formatCompactHour(tStr)}  ${tVal}${tempUnit} ${em} · ${pP >= 30 ? `${pP}% precip` : `${wS} ${windUnit}`}`);
        }
      }

      const highLine = roundedMax === roundedMin
        ? `Steady ${roundedMax}${tempUnit}${warmFeels !== null ? ` (feels ${warmFeels}${tempUnit})` : ""}`
        : `High ${roundedMax}${tempUnit}${warmFeels !== null ? ` (feels ${warmFeels}${tempUnit})` : ""} · Low ${roundedMin}${tempUnit}${coldFeels !== null ? ` (feels ${coldFeels}${tempUnit})` : ""}`;
      const sunLine = hasSunTimes
        ? `Sun ${sunrise} – ${sunset}${daylight ? ` (${daylight})` : ""}`
        : (isPolarNight ? "Polar night (no sunrise)" : (isMidnightSun ? "Midnight sun (24h daylight)" : ""));
      const briefLines = [
        highLine,
        [
          dayPrecipProbMax > 0 ? `Precip ${dayPrecipProbMax}%${dayPrecipSum > 0 ? ` (${dayPrecipSum.toFixed(2)} ${precipUnit})` : ""}` : "Dry (0% precip)",
          dayMaxWind > 0 ? `Wind up to ${Math.round(dayMaxWind)} ${windUnit}${dayMaxWindDir ? ` ${dayMaxWindDir}` : ""}${dayMaxGust > dayMaxWind + 5 ? ` (gusts ${Math.round(dayMaxGust)})` : ""}` : ""
        ].filter(Boolean).join(" · "),
        [
          roundedPeakUv > 0 ? `UV ${roundedPeakUv} (${uvCategory(roundedPeakUv)})${uvClock ? ` at ${uvClock}` : ""}${roundedPeakUv >= 6 ? " · SPF 30+" : ""}` : "",
          dayMaxAqi >= 0 ? `US AQI up to ${Math.round(dayMaxAqi)} (${aqiCategory(Math.round(dayMaxAqi)).full})` : ""
        ].filter(Boolean).join(" · "),
        sunLine,
        bestWindow ? `Best outdoor window: ${bestWindow}` : "",
        outlookRows.length > 0 ? `\nHourly outlook:\n${outlookRows.join("\n")}` : ""
      ].filter(Boolean);

      const titleSpan = roundedMax === roundedMin ? `${roundedMax}°` : `${roundedMax}° / ${roundedMin}°`;
      briefing = {
        kind: "allday",
        isoStart: `${dateIso}T00:00`,
        summary: `${bannerEmoji} ${titleSpan} Daily Briefing`,
        description: briefLines.join("\n")
      };
    }

    dailySummary.push({
      date: dateIso,
      high: foundTemps ? cleanZero(Math.round(maxTemp)) : null,
      low: foundTemps ? cleanZero(Math.round(minTemp)) : null,
      sunrise,
      sunset,
      daylight,
      bestWindow,
      briefing,
      peakUv: roundedPeakUv > 0 ? roundedPeakUv : null,
      precipProbMax: dayPrecipProbMax,
      aqiMax: dayMaxAqi >= 0 ? Math.round(dayMaxAqi) : null
    });

    if (foundTemps) {
      const roundedMax = cleanZero(Math.round(maxTemp));
      const roundedMin = cleanZero(Math.round(minTemp));
      const highPrefix = isPolarNight ? "Daily high" : "Daytime high";
      const lowPrefix = isPolarNight ? "Daily low" : "Daytime low";
      const warmCode = hourly.weather_code?.[warmestIdx];
      const warmIsDay = hourly.is_day?.[warmestIdx];
      const warmEmoji = wmoji(warmCode, warmIsDay);
      const warmLabel = wmoLabel(warmCode, warmIsDay);
      const peakUvClock = peakUvIdx >= 0 ? formatClockFromIso(times[peakUvIdx]) : "";
      const warmFeels = Number.isFinite(hourly.apparent_temperature?.[warmestIdx]) ? cleanZero(Math.round(hourly.apparent_temperature[warmestIdx])) : null;
      const warmWind = Number.isFinite(hourly.wind_speed_10m?.[warmestIdx]) ? Math.round(hourly.wind_speed_10m[warmestIdx]) : null;
      const warmDir = compassDirection(hourly.wind_direction_10m?.[warmestIdx]);
      const warmDesc = [`${highPrefix} · ${warmLabel}`];
      if (warmFeels !== null) warmDesc.push(`Feels like ${warmFeels}${tempUnit}`);
      if (roundedPeakUv > 0) {
        warmDesc.push(peakUvIdx !== warmestIdx && peakUvClock
          ? `Peak UV ${roundedPeakUv} at ${peakUvClock}`
          : `UV index ${roundedPeakUv}`);
      }
      if (warmWind !== null) warmDesc.push(`Wind ${warmWind} ${windUnit}${warmDir ? ` ${warmDir}` : ""}`);
      if (hasSunTimes) warmDesc.push(`Sun ${sunrise} – ${sunset}`);
      if (bestWindow) warmDesc.push(`Best window: ${bestWindow}`);

      const uvSuffix = roundedPeakUv >= minUV ? ` · UV ${roundedPeakUv}` : "";
      events.push({
        kind: "warm",
        isoStart: times[warmestIdx],
        summary: `↑ ${roundedMax}${tempUnit} ${warmEmoji}${uvSuffix}`.replace(/\s+/g, " ").trim(),
        description: warmDesc.join(" · "),
        temp: roundedMax,
        uv: roundedPeakUv,
        unit: tempUnit,
        condition: warmLabel,
        sunrise,
        sunset
      });

      if (coldestIdx !== warmestIdx && roundedMin !== roundedMax) {
        const coldCode = hourly.weather_code?.[coldestIdx];
        const coldIsDay = hourly.is_day?.[coldestIdx];
        const coldEmoji = wmoji(coldCode, coldIsDay);
        const coldLabel = wmoLabel(coldCode, coldIsDay);
        const coldFeels = Number.isFinite(hourly.apparent_temperature?.[coldestIdx]) ? cleanZero(Math.round(hourly.apparent_temperature[coldestIdx])) : null;
        const coldWind = Number.isFinite(hourly.wind_speed_10m?.[coldestIdx]) ? Math.round(hourly.wind_speed_10m[coldestIdx]) : null;
        const coldDir = compassDirection(hourly.wind_direction_10m?.[coldestIdx]);
        const coldDesc = [`${lowPrefix} · ${coldLabel}`];
        if (coldFeels !== null) coldDesc.push(`Feels like ${coldFeels}${tempUnit}`);
        if (coldWind !== null) coldDesc.push(`Wind ${coldWind} ${windUnit}${coldDir ? ` ${coldDir}` : ""}`);
        if (hasSunTimes) coldDesc.push(`Sun ${sunrise} – ${sunset}`);

        events.push({
          kind: "cold",
          isoStart: times[coldestIdx],
          summary: `↓ ${roundedMin}${tempUnit} ${coldEmoji}`.replace(/\s+/g, " ").trim(),
          description: coldDesc.join(" · "),
          temp: roundedMin,
          unit: tempUnit,
          condition: coldLabel,
          sunrise,
          sunset
        });
      }
    }

    if (includePrecip && peakPrecipIdx >= 0) {
      const pCode = hourly.weather_code?.[peakPrecipIdx];
      const pEmoji = wmoji(pCode, hourly.is_day?.[peakPrecipIdx]) || "☔";
      const pLabel = wmoLabel(pCode, hourly.is_day?.[peakPrecipIdx]);
      const minRate = precipUnit === "mm" ? 0.2 : 0.01;
      const ratePart = peakPrecipAmt >= minRate ? ` · Peak ${peakPrecipAmt.toFixed(2)} ${precipUnit}/hr` : "";
      events.push({
        kind: "precip",
        isoStart: times[peakPrecipIdx],
        summary: `${pEmoji} ${Math.round(peakPrecipProb)}% ${pLabel}`.trim(),
        description: `${pLabel} (${Math.round(peakPrecipProb)}% chance)${ratePart}`,
        precipProb: Math.round(peakPrecipProb),
        condition: pLabel
      });
    }

    if (includeWind && peakWindIdx >= 0) {
      const roundedWind = Math.round(peakWindSpeed);
      events.push({
        kind: "wind",
        isoStart: times[peakWindIdx],
        summary: `💨 ${roundedWind} ${windUnit} Wind`,
        description: `Peak wind ${roundedWind} ${windUnit}`,
        wind: roundedWind,
        windUnit,
        condition: "Windy"
      });
    }

    if (includeAqi && peakAqiIdx >= 0 && peakAqi >= 101) {
      const roundedAqi = Math.round(peakAqi);
      const cat = aqiCategory(roundedAqi);
      const aqiDesc = [`Peak US AQI ${roundedAqi} (${cat.full})`];
      if (peakPm25 !== null) aqiDesc.push(`PM2.5 ${peakPm25.toFixed(1)} µg/m³`);
      events.push({
        kind: "aqi",
        isoStart: times[peakAqiIdx],
        summary: `😷 AQI ${roundedAqi} · ${cat.short}`,
        description: aqiDesc.join(" · "),
        aqi: roundedAqi,
        condition: cat.full
      });
    }

    if (hasSunTimes && includeSun && sunsetIso) {
      events.push({
        kind: "sun",
        isoStart: sunsetIso,
        summary: `🌅 Sunset ${sunset}`,
        description: sunrise ? `Sunrise ${sunrise} · Sunset ${sunset}` : `Sunset ${sunset}`,
        sunrise,
        sunset,
        condition: "Sunset"
      });
    }
  }

  return {
    timezone: forecastData.timezone || "UTC",
    tempUnit,
    windUnit,
    dailySummary,
    events
  };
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
      // Always fetch metric once so switching °F <-> °C is instant (0 network requests)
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

// NOAA Tide Stations & Predictions helpers (compact 7-day localStorage cache eliminates repeated 1.4 MB downloads).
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

export function buildClientTideModel(predictions, options) {
  const {
    stationId,
    stationName,
    timezone = "America/New_York",
    unitLabel = "ft",
    includeNow = true,
    mode = "all",
    maxDays = 14
  } = options;

  const tzNow = getCurrentTimeInTimezone(timezone);
  const dayKeys = [];
  for (let d = 0; d < maxDays; d++) {
    dayKeys.push(addDaysToDateKey(tzNow.dateKey, d));
  }
  const daySet = new Set(dayKeys);

  const normalized = (predictions || [])
    .filter((p) => p && typeof p.t === "string")
    .map((p) => {
      const isoStart = p.t.replace(" ", "T");
      const isHigh = p.type === "H";
      const rawVal = Number.parseFloat(p.v);
      const val = Number.isFinite(rawVal) ? (Math.abs(rawVal) < 0.05 ? 0 : rawVal) : NaN;
      const heightText = Number.isFinite(val) ? `${val.toFixed(1)} ${unitLabel}` : "";
      return {
        isoStart,
        dateKey: isoStart.slice(0, 10),
        isHigh,
        height: Number.isFinite(val) ? val : null,
        heightText,
        clock: formatClockFromIso(isoStart)
      };
    });

  const events = [];

  if (includeNow && normalized.length > 0) {
    const nowLocalStr = `${tzNow.dateKey}T${String(tzNow.hour).padStart(2, "0")}:${String(tzNow.minute).padStart(2, "0")}`;
    const nextPred = normalized.find((p) => p.isoStart > nowLocalStr);
    if (nextPred) {
      const nextWord = nextPred.isHigh ? "High" : "Low";
      const statusText = nextPred.isHigh ? "Rising" : "Falling";
      events.push({
        kind: "now",
        isoStart: nowLocalStr,
        summary: `${statusText} → ${nextWord} ${nextPred.clock}`,
        description: `Tide currently ${statusText.toLowerCase()} toward ${nextWord.toLowerCase()} tide at ${nextPred.clock} (${nextPred.heightText}, MLLW).`,
        clock: formatClockFromIso(nowLocalStr),
        heightText: nextPred.heightText,
        stationId,
        stationName
      });
    }
  }

  for (let i = 0; i < normalized.length; i++) {
    const p = normalized[i];
    if (!daySet.has(p.dateKey)) continue;
    if (mode === "high" && !p.isHigh) continue;
    if (mode === "low" && p.isHigh) continue;

    const next = normalized[i + 1];
    const kind = p.isHigh ? "high" : "low";
    const arrow = p.isHigh ? "↑" : "↓";
    const label = p.isHigh ? "High" : "Low";
    const descParts = [`${label} tide at ${p.clock}`];
    if (p.heightText) descParts.push(`Height ${p.heightText} (MLLW)`);
    if (next) {
      descParts.push(`Next: ${next.isHigh ? "High" : "Low"} at ${next.clock}${next.heightText ? ` (${next.heightText})` : ""}`);
    }

    events.push({
      kind,
      isoStart: p.isoStart,
      summary: `${arrow} ${label} ${p.heightText}`.trim(),
      description: descParts.join(" · "),
      clock: p.clock,
      height: p.height,
      heightText: p.heightText,
      stationId,
      stationName
    });
  }

  const dailySummary = dayKeys.map((dateKey) => {
    const dayPreds = normalized.filter((p) => p.dateKey === dateKey && p.height !== null);
    const highs = dayPreds.filter((p) => p.isHigh).map((p) => p.height);
    const lows = dayPreds.filter((p) => !p.isHigh).map((p) => p.height);
    const maxHigh = highs.length ? Math.max(...highs) : null;
    const minLow = lows.length ? Math.min(...lows) : null;
    let briefing = null;
    if (maxHigh !== null && minLow !== null) {
      const swing = maxHigh - minLow;
      const schedule = dayPreds.map((p) => `${p.clock.padStart(8, " ")}  ${p.isHigh ? "↑ High" : "↓ Low "}  ${p.heightText}`);
      briefing = {
        kind: "allday",
        isoStart: `${dateKey}T00:00`,
        summary: `🌊 H ${maxHigh.toFixed(1)} ${unitLabel} · L ${minLow.toFixed(1)} ${unitLabel}`,
        description: `Tidal range ${swing.toFixed(1)} ${unitLabel} (MLLW) · NOAA Station ${stationId}\n\n${schedule.join("\n")}\n\nInformational only · Not for navigation`
      };
    }
    return {
      date: dateKey,
      maxHigh,
      minLow,
      briefing
    };
  });

  return {
    stationId,
    stationName,
    timezone,
    unitLabel,
    mode,
    dailySummary,
    events
  };
}

// Bounded cache + localStorage SWR + in-flight coalescing for 14-day NOAA predictions per (stationId, units).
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
    // Compute date window in the station's timezone so users in far-away timezones never clip Day 0 or Day 13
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

// Invoker Commands copy button wiring with progressive fallback and VoiceOver repeat-announcement fix.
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
      // Fallback for non-HTTPS or restricted contexts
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
