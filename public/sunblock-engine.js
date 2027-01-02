// Shared zero-dependency ESM weather, NWS alert, AQI, and NOAA tide model engine.
// Imported by both the Cloudflare Worker (worker.js) and the browser preview (sunblock-core.js).
// Server-only RFC 5545 .ics serialization and NWS hourly normalization live in ../server-ics.js.

const tzFormatterCache = new Map();

export function getTzFormatter(timeZone) {
  let fmt = tzFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    });
    if (tzFormatterCache.size >= 128) {
      tzFormatterCache.delete(tzFormatterCache.keys().next().value);
    }
    tzFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function isValidTimeZone(value) {
  const trimmed = String(value ?? "").trim();
  if (!/^[A-Za-z0-9/_+-]{1,64}$/.test(trimmed)) return false;
  try {
    getTzFormatter(trimmed);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeTimeZone(value, fallback = "UTC") {
  const trimmed = String(value ?? "").trim();
  return isValidTimeZone(trimmed) ? trimmed : fallback;
}

function getTimeZoneParts(timeZone, dateObj) {
  const parts = getTzFormatter(timeZone).formatToParts(dateObj);
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  return map;
}

function getTimeZoneOffsetMs(utcMs, timeZone) {
  const map = getTimeZoneParts(timeZone, new Date(utcMs));
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour) % 24,
    Number(map.minute),
    Number(map.second)
  );
  return asUtc - utcMs;
}

export function calDateUTC(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hour = String(date.getUTCHours()).padStart(2, "0");
  const minute = String(date.getUTCMinutes()).padStart(2, "0");
  const second = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}${month}${day}T${hour}${minute}${second}Z`;
}

export function calDateStr(isoStr) {
  if (typeof isoStr !== "string") return "";
  const digits = isoStr.replace(/[^0-9]/g, "");
  if (digits.length < 12) return "";
  return `${digits.slice(0, 8)}T${digits.slice(8, 12)}${(digits.slice(12, 14) || "00").padEnd(2, "0")}`;
}

// Convert a local wall-clock ISO timestamp in an IANA timezone to UTC milliseconds.
// Two-pass offset refinement handles DST transitions accurately.
export function localIsoToUtcMs(isoStr, timeZone) {
  if (typeof isoStr !== "string") return NaN;
  const m = isoStr.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return NaN;
  const naiveUtc = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] || "0")
  );
  if (!Number.isFinite(naiveUtc)) return NaN;
  if (!timeZone || timeZone === "UTC" || timeZone === "GMT") {
    return naiveUtc;
  }
  try {
    const off1 = getTimeZoneOffsetMs(naiveUtc, timeZone);
    let utcMs = naiveUtc - off1;
    const off2 = getTimeZoneOffsetMs(utcMs, timeZone);
    if (off2 !== off1) {
      utcMs = naiveUtc - off2;
    }
    return utcMs;
  } catch {
    return NaN;
  }
}

export function localIsoToUtc(isoStr, timeZone, addMs = 0) {
  const ms = localIsoToUtcMs(isoStr, timeZone);
  return Number.isFinite(ms) ? calDateUTC(new Date(ms + addMs)) : "";
}

export function parseGmtTimestampMs(gmtStr) {
  if (typeof gmtStr !== "string") return NaN;
  const m = gmtStr.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return NaN;
  return Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] || "0")
  );
}

export function cleanZero(num) {
  return Object.is(num, -0) || num === 0 ? 0 : num;
}

// Accurate NWS service area bounding boxes (CONUS + AK + HI + PR/VI + GU/MP + AS),
// avoiding Canada, Mexico, Caribbean, and open ocean false hits.
export function isUsCoordinates(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  // Contiguous US (trimmed along Canadian and Mexican borders)
  if (lat >= 24.4 && lat <= 49.4 && lon >= -125.0 && lon <= -66.8) {
    if (lat > 47.5 && lon > -83.0) return false;                    // Northern QC/NB/NS
    if (lat > 45.0 && lon > -83.0 && lon < -71.1) return false;     // Montreal / Ottawa / southern QC
    if (lat > 43.3 && lon > -82.3 && lon < -79.0) return false;     // Toronto / southern Ontario
    if (lat < 31.3 && lon < -108.2) return false;                   // Baja / Sonora, Mexico
    if (lat < 25.8 && (lon < -82.0 || lon > -79.8)) return false;   // Gulf / Bahamas / northern Mexico
    return true;
  }
  // Alaska (mainland + Aleutians crossing antimeridian)
  if (lat >= 51.0 && lat <= 71.6 && ((lon >= -180.0 && lon <= -129.8) || (lon >= 172.0 && lon <= 180.0))) return true;
  // Hawaii
  if (lat >= 18.8 && lat <= 22.4 && lon >= -160.6 && lon <= -154.6) return true;
  // Puerto Rico & US Virgin Islands
  if (lat >= 17.6 && lat <= 18.6 && lon >= -67.5 && lon <= -64.5) return true;
  // Guam & Northern Mariana Islands
  if (lat >= 13.1 && lat <= 20.6 && lon >= 144.5 && lon <= 146.2) return true;
  // American Samoa
  if (lat >= -14.6 && lat <= -14.0 && lon >= -171.2 && lon <= -169.3) return true;
  return false;
}

export function addDaysToDateKey(dateKey, offsetDays) {
  const m = String(dateKey || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return dateKey;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + offsetDays));
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

export function formatLocalClock(isoStr) {
  if (typeof isoStr !== "string") return "";
  const match = isoStr.match(/[T ](\d{2}):(\d{2})/);
  if (!match) return "";
  const hour24 = parseInt(match[1], 10);
  const minute = match[2];
  const suffix = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 || 12;
  return `${hour12}:${minute} ${suffix}`;
}

export function formatNowInTimezone(timeZone, nowDate = new Date()) {
  try {
    const map = getTimeZoneParts(timeZone, nowDate);
    const hour = String(Number(map.hour) % 24).padStart(2, "0");
    if (map.year && map.month && map.day) {
      return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}`;
    }
  } catch {
    // Fallback to UTC ISO slice below
  }
  return nowDate.toISOString().slice(0, 16);
}

export function noaaStationToTimeZone(state, timezonecorr) {
  const st = String(state ?? "").trim().toUpperCase();
  const hasOffset = timezonecorr !== null && timezonecorr !== undefined && String(timezonecorr).trim() !== "";
  const offset = hasOffset ? Number(timezonecorr) : NaN;
  if (st === "AK" && offset === -10) return "America/Adak";
  if (st === "HI") return "Pacific/Honolulu";
  if (st === "AK") return "America/Anchorage";
  if (st === "AZ") return "America/Phoenix";
  if (st === "PR" || st === "VI") return "America/Puerto_Rico";
  if (st === "GU" || st === "MP") return "Pacific/Guam";
  if (st === "AS") return "Pacific/Pago_Pago";
  if (Number.isFinite(offset)) {
    if (offset === -11) return "Pacific/Pago_Pago";
    if (offset === -10) return "Pacific/Honolulu";
    if (offset === -9) return "America/Anchorage";
    if (offset === -8) return "America/Los_Angeles";
    if (offset === -7) return "America/Denver";
    if (offset === -6) return "America/Chicago";
    if (offset === -5) return "America/New_York";
    if (offset === -4) return "Atlantic/Bermuda";
    if (offset === 9) return "Pacific/Palau";
    if (offset === 10) return "Pacific/Guam";
    if (offset === 11) return "Pacific/Pohnpei";
    if (offset === 12) return "Pacific/Wake";
  }
  if (st === "CA" || st === "OR" || st === "WA") return "America/Los_Angeles";
  if (st === "TX" || st === "LA" || st === "MS" || st === "AL") return "America/Chicago";
  return "America/New_York";
}

// Strip ASCII/Unicode control chars (including NUL, CR, LF, U+2028/U+2029) and clamp length.
export function sanitizeSingleLine(value, maxLen = 120) {
  return String(value ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1F\x7F\u2028\u2029]+/g, " ")
    .replace(/\u200D{2,}/g, "")
    .trim()
    .slice(0, maxLen);
}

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

export function wmoji(code, isDay = 1) {
  if (Number(isDay) === 0) {
    if (code === 0 || code === 1) return "🌙";
    if (code === 2) return "☁️";
  }
  return WMO_INFO[code]?.emoji || "";
}

export function wmoLabel(code, isDay = 1) {
  if (Number(isDay) === 0 && code === 0) return "Clear night";
  return WMO_INFO[code]?.label || "Forecast";
}

export function parseBoolOption(val, defaultVal) {
  if (val === undefined || val === null || val === "") return defaultVal;
  const norm = String(val).trim().toLowerCase();
  if (norm === "0" || norm === "false" || norm === "off" || norm === "no") return false;
  if (norm === "1" || norm === "true" || norm === "on" || norm === "yes") return true;
  return defaultVal;
}

export function parseMinUv(val) {
  if (val === undefined || val === null || val === "") return 3;
  const norm = String(val).trim().toLowerCase();
  if (norm === "off" || norm === "none" || norm === "false") return Infinity;
  const num = Number(norm);
  if (!Number.isFinite(num) || num < 0) return 3;
  return Math.min(15, Math.round(num));
}

export function parseDays(val, defaultDays = 14) {
  if (val === undefined || val === null || val === "") return defaultDays;
  const num = parseInt(String(val), 10);
  if (!Number.isFinite(num)) return defaultDays;
  return Math.max(1, Math.min(16, num));
}

export function parseTideMode(val) {
  const norm = String(val ?? "").trim().toLowerCase();
  if (norm === "high" || norm === "h") return "high";
  if (norm === "low" || norm === "l") return "low";
  return "all";
}

export function parseMinAqi(val) {
  if (val === undefined || val === null || val === "") return Infinity;
  const norm = String(val).trim().toLowerCase();
  if (norm === "0" || norm === "false" || norm === "off" || norm === "no" || norm === "none") return Infinity;
  if (norm === "1" || norm === "true" || norm === "on" || norm === "yes") return 101;
  const num = Number(norm);
  if (!Number.isFinite(num) || num <= 0) return Infinity;
  return Math.max(25, Math.min(300, Math.round(num)));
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

export function uvCategory(uv) {
  if (uv >= 11) return "Extreme";
  if (uv >= 8) return "Very high";
  if (uv >= 6) return "High";
  if (uv >= 3) return "Moderate";
  return "Low";
}

export function formatDaylightDuration(sunriseIso, sunsetIso) {
  if (typeof sunriseIso !== "string" || typeof sunsetIso !== "string") return "";
  const m1 = sunriseIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  const m2 = sunsetIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m1 || !m2) return "";
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]), Number(m1[4]), Number(m1[5]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]), Number(m2[4]), Number(m2[5]));
  let mins = Math.round((t2 - t1) / 60000);
  if (mins < 0) mins += 1440;
  if (mins <= 0 || mins >= 1440) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export function compactClock(clockStr) {
  return String(clockStr || "").replace(" AM", "a").replace(" PM", "p");
}

function formatCompactHour(isoStr) {
  if (typeof isoStr !== "string") return "";
  const m = isoStr.match(/T(\d{2}):/);
  if (!m) return "";
  const h24 = parseInt(m[1], 10);
  return `${String(h24 % 12 || 12).padStart(2, " ")} ${h24 >= 12 ? "PM" : "AM"}`;
}

const NWS_SEVERITY_RANK = { Extreme: 3, Severe: 2, Moderate: 1 };

export function normalizeNwsAlerts(alertData, timeZone, latKey = "0.00", lonKey = "0.00", nowMs = Date.now()) {
  const features = Array.isArray(alertData?.features) ? alertData.features : [];
  const seen = new Set();
  const candidates = [];

  for (const f of features) {
    const p = f?.properties;
    if (!p || !p.event) continue;
    if (p.status && p.status !== "Actual") continue;
    if (p.messageType === "Cancel") continue;
    const rank = NWS_SEVERITY_RANK[p.severity] || 0;
    if (rank <= 0) continue;
    const eventName = sanitizeSingleLine(p.event, 80);
    if (!eventName) continue;

    const startDate = new Date(p.onset || p.effective || "");
    const endDate = new Date(p.ends || p.expires || "");
    if (!Number.isFinite(startDate.getTime())) continue;
    const endMs = Number.isFinite(endDate.getTime()) && endDate.getTime() > startDate.getTime()
      ? endDate.getTime()
      : startDate.getTime() + 3600000;
    if (endMs <= nowMs) continue;

    const utcStart = calDateUTC(startDate);
    const utcEnd = calDateUTC(new Date(endMs));
    const dedupKey = `${eventName.toLowerCase()}|${utcStart.slice(0, 11)}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const startLocalIso = formatNowInTimezone(timeZone, startDate);
    const headline = sanitizeSingleLine(p.headline || "", 220);
    const instruction = sanitizeSingleLine(p.instruction || "", 260);
    const sender = sanitizeSingleLine(p.senderName || "National Weather Service", 80);
    const descParts = [
      `${p.severity} · ${headline || eventName}`,
      instruction,
      `Source: ${sender} (NOAA/NWS)`,
      "Sunblock · https://sunblock.app"
    ].filter(Boolean);

    const slug = eventName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
    candidates.push({
      rank,
      event: {
        kind: "alert",
        uid: `sunblock-nws-${latKey}-${lonKey}-${slug}-${utcStart.slice(0, 11)}@sunblock.app`,
        start: calDateStr(startLocalIso),
        utcStart,
        utcEnd,
        isoStart: startLocalIso,
        isoEnd: formatNowInTimezone(timeZone, new Date(endMs)),
        summary: `⚠️ ${eventName}`,
        description: descParts.join("\n"),
        severity: p.severity,
        condition: eventName
      }
    });
  }

  return candidates
    .sort((a, b) => b.rank - a.rank || a.event.utcStart.localeCompare(b.event.utcStart))
    .slice(0, 3)
    .map((c) => c.event);
}

// Convert a cached metric forecast payload to Imperial (°F, mph, in) in <0.1 ms.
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
  const hourly = {
    ...h,
    temperature_2m: mapArr(h.temperature_2m, cToF),
    apparent_temperature: mapArr(h.apparent_temperature, cToF),
    wind_speed_10m: mapArr(h.wind_speed_10m, kmhToMph),
    wind_gusts_10m: mapArr(h.wind_gusts_10m, kmhToMph),
    precipitation: mapArr(h.precipitation, mmToIn)
  };

  const d = metricData.daily || {};
  const daily = {
    ...d,
    precipitation_sum: mapArr(d.precipitation_sum, mmToIn)
  };

  return {
    ...metricData,
    current_units: {
      ...(metricData.current_units || {}),
      temperature_2m: "°F",
      apparent_temperature: "°F",
      wind_speed_10m: "mph",
      wind_gusts_10m: "mph"
    },
    hourly_units: {
      ...(metricData.hourly_units || {}),
      temperature_2m: "°F",
      apparent_temperature: "°F",
      wind_speed_10m: "mph",
      wind_gusts_10m: "mph",
      precipitation: "in"
    },
    daily_units: {
      ...(metricData.daily_units || {}),
      precipitation_sum: "in"
    },
    current: cur,
    hourly,
    daily
  };
}

function nextClockAfterHour(isoStr) {
  const m = typeof isoStr === "string" ? isoStr.match(/T(\d{2}):(\d{2})/) : null;
  if (!m) return formatLocalClock(isoStr);
  const nextH = (parseInt(m[1], 10) + 1) % 24;
  return formatLocalClock(`2000-01-01T${String(nextH).padStart(2, "0")}:${m[2]}`);
}

export function findBestOutdoorWindow(indices, hourly, windThreshold, tempUnit) {
  const scored = [];
  for (const i of indices) {
    if (Number(hourly.is_day?.[i]) !== 1) continue;
    const temp = hourly.temperature_2m?.[i];
    if (!Number.isFinite(temp)) continue;
    const pProb = Number(hourly.precipitation_probability?.[i] ?? 0);
    const pAmt = Number(hourly.precipitation?.[i] ?? 0);
    const wind = Number(hourly.wind_speed_10m?.[i] ?? 0);
    const isDry = pProb < 35 && pAmt <= 0;
    if (!isDry) continue;
    const idealTemp = tempUnit === "°C" ? 21 : 70;
    const tempPenalty = Math.abs(temp - idealTemp) * (tempUnit === "°C" ? 1.8 : 1);
    const windPenalty = wind >= windThreshold ? 25 : wind * 0.5;
    const score = 100 - tempPenalty - windPenalty - pProb * 0.4;
    scored.push({ i, temp, score, code: hourly.weather_code?.[i] });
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
      if (avg > bestAvg) {
        bestAvg = avg;
        bestStart = s;
        bestLen = len;
      }
    }
  }
  if (!Number.isFinite(bestAvg)) return "";
  const slice = scored.slice(bestStart, bestStart + bestLen);
  const startClock = formatLocalClock(hourly.time[slice[0].i]);
  const lastHourIso = hourly.time[slice[slice.length - 1].i];
  const endIdx = slice[slice.length - 1].i + 1;
  const endClock = hourly.time[endIdx] ? formatLocalClock(hourly.time[endIdx]) : nextClockAfterHour(lastHourIso);
  const minT = cleanZero(Math.round(Math.min(...slice.map((x) => x.temp))));
  const maxT = cleanZero(Math.round(Math.max(...slice.map((x) => x.temp))));
  const tempRange = minT === maxT ? `${maxT}${tempUnit}` : `${minT}–${maxT}${tempUnit}`;
  const sunnyHours = slice.filter((x) => x.code === 0 || x.code === 1).length;
  const skyWord = sunnyHours >= Math.ceil(slice.length / 2) ? "sunny" : "dry";
  return `${startClock} – ${endClock} (${tempRange}, ${skyWord})`;
}

// Compute monotonic UTC milliseconds per hourly index so DST fall-back repeated hours never collide.
function resolveHourlyUtcMs(times, timeZone, providedUtcMs) {
  const out = new Array(times.length);
  let prev = -Infinity;
  for (let i = 0; i < times.length; i++) {
    let ms = Array.isArray(providedUtcMs) && Number.isFinite(providedUtcMs[i])
      ? providedUtcMs[i]
      : localIsoToUtcMs(times[i], timeZone);
    if (Number.isFinite(ms) && Number.isFinite(prev) && ms <= prev) {
      ms = prev + 3600000;
    }
    out[i] = ms;
    if (Number.isFinite(ms)) prev = ms;
  }
  return out;
}

export function weatherSourceCredit(source) {
  switch (String(source || "").toLowerCase()) {
    case "noaa-nws": return "NOAA/NWS (Public Domain)";
    case "met-no": return "Data from MET Norway (CC BY 4.0)";
    case "weatherapi": return "WeatherAPI.com";
    case "openweathermap": return "OpenWeatherMap (CC BY-SA 4.0)";
    default: return "NOAA/NWS & MET Norway";
  }
}

export function aqiSourceCredit(source) {
  switch (String(source || "").toLowerCase()) {
    case "airnow": return "EPA AirNow (Public Domain)";
    case "openaq": return "OpenAQ";
    case "weatherapi": return "WeatherAPI.com";
    default: return "Air Quality Data";
  }
}

// Build structured weather events + daily briefings from normalized NWS, MET Norway, WeatherAPI, or OpenWeatherMap data.
export function buildWeatherModel(forecastData, options = {}) {
  const {
    latitude = 0,
    longitude = 0,
    address = "",
    minUV = 3,
    minAqi = Infinity,
    aqiData = null,
    alertsData = null,
    includeNow = true,
    includeAllDay = true,
    includePrecip = true,
    includeWind = false,
    includeSun = false,
    verbose = false,
    maxDays = 14,
    staleAgeMs = 0,
    nowDate = new Date()
  } = options;

  const tz = sanitizeTimeZone(forecastData.timezone, "UTC");
  const providerSource = forecastData.source || "met-no";
  const isNwsSource = providerSource === "noaa-nws";
  const hasQpf = forecastData.hasQpf !== false && !isNwsSource;
  const hasPrecipProb = forecastData.hasPrecipProb !== false;
  const sourceCredit = weatherSourceCredit(providerSource);
  const aqiCredit = aqiSourceCredit(aqiData?.source);
  const tempUnit = forecastData.current_units?.temperature_2m || forecastData.hourly_units?.temperature_2m || "°F";
  const rawWindUnit = forecastData.current_units?.wind_speed_10m || forecastData.hourly_units?.wind_speed_10m || "mph";
  const windUnit = rawWindUnit === "mp/h" ? "mph" : rawWindUnit;
  const precipUnit = forecastData.hourly_units?.precipitation || forecastData.daily_units?.precipitation_sum || "in";
  const windThreshold = windUnit === "km/h" ? 32 : 20;
  const latNum = Number(latitude || 0);
  const lonNum = Number(longitude || 0);
  const latKey = latNum.toFixed(2);
  const lonKey = lonNum.toFixed(2);

  const hourly = forecastData.hourly || { time: [] };
  const daily = forecastData.daily || {};
  const times = hourly.time || [];
  const hourlyUtcMs = resolveHourlyUtcMs(times, tz, hourly.utc_ms);
  const events = [];
  const dailySummary = [];

  if (verbose) {
    const maxHours = Math.min(48, times.length);
    const seenUids = new Set();
    for (let i = 0; i < maxHours; i++) {
      const rawT = hourly.temperature_2m?.[i];
      if (!Number.isFinite(rawT)) continue;
      const startMs = hourlyUtcMs[i];
      if (!Number.isFinite(startMs)) continue;
      const nextMs = hourlyUtcMs[i + 1];
      const endMs = Number.isFinite(nextMs) && nextMs > startMs ? nextMs : startMs + 3600000;
      const start = calDateStr(times[i]);
      const utcStart = calDateUTC(new Date(startMs));
      const utcEnd = calDateUTC(new Date(endMs));
      const temp = cleanZero(Math.round(rawT));
      const code = hourly.weather_code?.[i];
      const isDay = hourly.is_day?.[i];
      let uid = `sunblock-cal-${latKey}-${lonKey}-${utcStart}-hr@sunblock.app`;
      if (seenUids.has(uid)) {
        uid = `sunblock-cal-${latKey}-${lonKey}-${utcStart}-${i}-hr@sunblock.app`;
      }
      seenUids.add(uid);
      events.push({
        kind: "hourly",
        uid,
        start,
        utcStart,
        utcEnd,
        isoStart: times[i],
        summary: `${temp}${tempUnit} ${wmoji(code, isDay)}`.trim(),
        description: `${wmoLabel(code, isDay)}`,
        temp,
        unit: tempUnit,
        weatherCode: code
      });
    }
    return {
      source: providerSource,
      location: address,
      latitude: Number(latKey),
      longitude: Number(lonKey),
      timezone: tz,
      tempUnit,
      windUnit,
      precipUnit,
      dailySummary,
      events
    };
  }

  // Suppress "Now" if serving >2h stale fallback data or if current temperature is missing/null.
  if (includeNow && staleAgeMs <= 2 * 3600000 && forecastData.current && forecastData.current.time &&
      Number.isFinite(forecastData.current.temperature_2m)) {
    const curTemp = cleanZero(Math.round(forecastData.current.temperature_2m));
    const curCode = forecastData.current.weather_code;
    const curIsDay = forecastData.current.is_day !== undefined ? Number(forecastData.current.is_day) : 1;
    const feelsLike = Number.isFinite(forecastData.current.apparent_temperature)
      ? cleanZero(Math.round(forecastData.current.apparent_temperature))
      : null;
    const wind = Number.isFinite(forecastData.current.wind_speed_10m)
      ? Math.round(forecastData.current.wind_speed_10m)
      : null;

    const descParts = [wmoLabel(curCode, curIsDay)];
    if (feelsLike !== null) descParts.push(`Feels like ${feelsLike}${tempUnit}`);
    if (wind !== null) descParts.push(`Wind ${wind} ${windUnit}`);

    const curUtcMs = Number.isFinite(forecastData.current.utc_ms)
      ? forecastData.current.utc_ms
      : localIsoToUtcMs(forecastData.current.time, tz);
    if (Number.isFinite(curUtcMs) && (nowDate.getTime() - curUtcMs) <= 2 * 3600000) {
      events.push({
        kind: "now",
        uid: `sunblock-cal-${latKey}-${lonKey}-now@sunblock.app`,
        start: calDateStr(forecastData.current.time),
        utcStart: calDateUTC(new Date(curUtcMs)),
        utcEnd: calDateUTC(new Date(curUtcMs + 15 * 60000)),
        duration: "PT15M",
        isoStart: forecastData.current.time,
        summary: `Now ${curTemp}${tempUnit} ${wmoji(curCode, curIsDay)}`.trim(),
        description: descParts.join(" · "),
        temp: curTemp,
        feelsLike,
        wind,
        windUnit,
        unit: tempUnit,
        weatherCode: curCode,
        condition: wmoLabel(curCode, curIsDay)
      });
    }
  }

  if (alertsData) {
    for (const alertEv of normalizeNwsAlerts(alertsData, tz, latKey, lonKey, nowDate.getTime())) {
      events.push(alertEv);
    }
  }

  const buckets = new Map();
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
        const prev = aqiByTime.get(aTimes[k]);
        if (!prev || val > prev.aqi) {
          aqiByTime.set(aTimes[k], { aqi: val, pm25: Number.isFinite(pm) ? pm : null });
        }
      }
    }
  }

  const dateKeys = Array.from(buckets.keys()).slice(0, maxDays);

  for (let dayPos = 0; dayPos < dateKeys.length; dayPos++) {
    const dateIso = dateKeys[dayPos];
    const dateKey = dateIso.replace(/-/g, "");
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
    // Honor explicit astronomical polar state when provided (works on sparse 6-hourly forecasts too),
    // otherwise require near-complete high-latitude days so evening NWS slices never claim Polar night.
    const dailyPolar = daily.polar?.[dIdx] || "";
    const isFullDay = indices.length >= 20;
    const isHighLat = Math.abs(latNum) >= 60;
    const isPolarNight = dailyPolar === "night" || (isFullDay && isHighLat && daylightCount === 0);
    const isMidnightSun = dailyPolar === "day" || (isFullDay && isHighLat && daylightCount > 0 && daylightCount >= indices.length);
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

    let derivedPrecipSum = 0;
    let derivedPrecipProbMax = 0;

    for (const i of indices) {
      const tStr = times[i];
      const temp = hourly.temperature_2m?.[i];
      const isDay = Number(hourly.is_day?.[i]) === 1;
      const hourMatch = typeof tStr === "string" ? tStr.match(/T(\d{2}):/) : null;
      const localHour = hourMatch ? parseInt(hourMatch[1], 10) : -1;
      const isWakingOrDay = isDay || (localHour >= 6 && localHour <= 21);

      const pProbAll = Number(hourly.precipitation_probability?.[i] ?? 0);
      const pAmtAll = Number(hourly.precipitation?.[i] ?? hourly.rain?.[i] ?? 0);
      if (Number.isFinite(pProbAll) && pProbAll > derivedPrecipProbMax) derivedPrecipProbMax = pProbAll;
      if (hasQpf && Number.isFinite(pAmtAll) && pAmtAll > 0) derivedPrecipSum += pAmtAll;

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
        const pAmt = Number(hourly.precipitation?.[i] ?? hourly.rain?.[i] ?? 0);
        const wCode = Number(hourly.weather_code?.[i] ?? 0);
        const minAmtThreshold = precipUnit === "mm" ? 0.3 : 0.012;
        let precipQualifies = false;
        let betterPrecip = false;
        if (hasPrecipProb) {
          precipQualifies = hasQpf ? (pProb >= 45 && pAmt > 0) : (pProb >= 45 && wCode >= 51);
          betterPrecip = pProb > peakPrecipProb || (pProb === peakPrecipProb && pAmt > peakPrecipAmt);
        } else if (hasQpf) {
          precipQualifies = pAmt >= minAmtThreshold;
          betterPrecip = pAmt > peakPrecipAmt;
        }
        if (precipQualifies && betterPrecip) {
          peakPrecipProb = hasPrecipProb ? pProb : 0;
          peakPrecipAmt = hasQpf ? pAmt : 0;
          peakPrecipIdx = i;
        }

        const wSpd = Number(hourly.wind_speed_10m?.[i] ?? 0);
        const wGust = Number(hourly.wind_gusts_10m?.[i] ?? 0);
        const wDir = compassDirection(hourly.wind_direction_10m?.[i]);
        if (wSpd > dayMaxWind) {
          dayMaxWind = wSpd;
          dayMaxWindDir = wDir;
        }
        if (wGust > dayMaxGust) {
          dayMaxGust = wGust;
        }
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
    const rawSunriseStr = formatLocalClock(sunriseIso);
    const rawSunsetStr = formatLocalClock(sunsetIso);
    const hasSunTimes = Boolean(
      rawSunriseStr && rawSunsetStr && sunriseIso !== sunsetIso && !isPolarNight && !isMidnightSun
    );
    const sunriseStr = hasSunTimes ? rawSunriseStr : "";
    const sunsetStr = hasSunTimes ? rawSunsetStr : "";
    const daylightDur = hasSunTimes ? formatDaylightDuration(sunriseIso, sunsetIso) : "";
    const rawDailySum = daily.precipitation_sum?.[dIdx];
    const rawDailyProb = daily.precipitation_probability_max?.[dIdx];
    const dayPrecipSum = hasQpf
      ? (Number.isFinite(Number(rawDailySum)) ? Number(rawDailySum) : derivedPrecipSum)
      : 0;
    const dayPrecipProbMax = Number.isFinite(Number(rawDailyProb)) ? Number(rawDailyProb) : derivedPrecipProbMax;
    const roundedPeakUv = Math.round(peakUv);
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
      const tempSpan = roundedMax === roundedMin ? `${roundedMax}°` : `${roundedMax}°/${roundedMin}°`;
      const bannerParts = [`${bannerEmoji} ${tempSpan}`];
      if (peakPrecipIdx >= 0) {
        const pCode = hourly.weather_code?.[peakPrecipIdx];
        const isSnow = [71, 73, 75, 77, 85, 86].includes(pCode);
        const kindWord = isSnow ? "snow" : "rain";
        if (hasPrecipProb && peakPrecipProb > 0) {
          bannerParts.push(`${Math.round(peakPrecipProb)}% ${kindWord}`);
        } else if (dayPrecipSum > 0) {
          const sumTxt = precipUnit === "mm" ? `${dayPrecipSum.toFixed(1)} mm` : `${dayPrecipSum.toFixed(2)} in`;
          bannerParts.push(`${sumTxt} ${kindWord}`);
        } else {
          bannerParts.push(isSnow ? "Snow" : "Rain");
        }
      } else if (roundedPeakUv >= minUV) {
        bannerParts.push(`UV ${roundedPeakUv}`);
      }
      if (hasSunTimes) {
        bannerParts.push(`${compactClock(sunriseStr)}–${compactClock(sunsetStr)}`);
      } else if (isPolarNight) {
        bannerParts.push("Polar night");
      } else if (isMidnightSun) {
        bannerParts.push("24h daylight");
      }

      const warmFeels = Number.isFinite(hourly.apparent_temperature?.[warmestIdx])
        ? cleanZero(Math.round(hourly.apparent_temperature[warmestIdx]))
        : null;
      const coldFeels = Number.isFinite(hourly.apparent_temperature?.[coldestIdx])
        ? cleanZero(Math.round(hourly.apparent_temperature[coldestIdx]))
        : null;
      const highLine = roundedMax === roundedMin
        ? `Steady ${roundedMax}${tempUnit}${warmFeels !== null ? ` (feels ${warmFeels}${tempUnit})` : ""}`
        : `High ${roundedMax}${tempUnit}${warmFeels !== null ? ` (feels ${warmFeels}${tempUnit})` : ""} · Low ${roundedMin}${tempUnit}${coldFeels !== null ? ` (feels ${coldFeels}${tempUnit})` : ""}`;
      const windLine = dayMaxWind > 0
        ? `Wind up to ${Math.round(dayMaxWind)} ${windUnit}${dayMaxWindDir ? ` ${dayMaxWindDir}` : ""}${dayMaxGust > dayMaxWind + 5 ? ` (gusts ${Math.round(dayMaxGust)})` : ""}`
        : "";
      const rainLine = hasPrecipProb
        ? (dayPrecipProbMax > 0
            ? `Precip ${Math.round(dayPrecipProbMax)}%${dayPrecipSum > 0 ? ` (${dayPrecipSum.toFixed(2)} ${precipUnit})` : ""}`
            : "Dry (0% precip)")
        : (dayPrecipSum > 0
            ? `Precip ${dayPrecipSum.toFixed(precipUnit === "mm" ? 1 : 2)} ${precipUnit}`
            : "Dry");
      const uvClock = peakUvIdx >= 0 ? formatLocalClock(times[peakUvIdx]) : "";
      const uvLine = roundedPeakUv > 0
        ? `UV ${roundedPeakUv} (${uvCategory(roundedPeakUv)})${uvClock ? ` at ${uvClock}` : ""}${roundedPeakUv >= 6 ? " · SPF 30+" : ""}`
        : "";
      const sunLine = hasSunTimes
        ? `Sun ${sunriseStr} – ${sunsetStr}${daylightDur ? ` (${daylightDur})` : ""}`
        : (isPolarNight ? "Polar night (no sunrise)" : (isMidnightSun ? "Midnight sun (24h daylight)" : ""));
      const aqiLine = dayMaxAqi >= 0
        ? `US AQI up to ${Math.round(dayMaxAqi)} (${aqiCategory(Math.round(dayMaxAqi)).full})`
        : "";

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
          const extra = pP >= 30 ? `${pP}% precip` : `${wS} ${windUnit}`;
          outlookRows.push(`${formatCompactHour(tStr)}  ${tVal}${tempUnit} ${em} · ${extra}`);
        }
      }

      const coreBriefLines = [
        highLine,
        [rainLine, windLine].filter(Boolean).join(" · "),
        [uvLine, aqiLine].filter(Boolean).join(" · "),
        sunLine,
        bestWindow ? `Best outdoor window: ${bestWindow}` : "",
        outlookRows.length > 0 ? `\nHourly outlook:\n${outlookRows.join("\n")}` : ""
      ].filter(Boolean);

      const titleSpan = roundedMax === roundedMin ? `${roundedMax}°` : `${roundedMax}° / ${roundedMin}°`;
      briefing = {
        kind: "allday",
        isoStart: `${dateIso}T00:00`,
        summary: `${bannerEmoji} ${titleSpan} Daily Briefing`,
        description: coreBriefLines.join("\n")
      };

      if (includeAllDay && dateKey) {
        const nextDateKey = addDaysToDateKey(dateIso, 1).replace(/-/g, "");
        events.push({
          kind: "allday",
          allDay: true,
          uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-summary@sunblock.app`,
          dateStart: dateKey,
          dateEnd: nextDateKey,
          start: `${dateKey}T000000`,
          isoStart: `${dateIso}T00:00`,
          summary: bannerParts.join(" · ").replace(/\s+/g, " ").trim(),
          description: [
            ...coreBriefLines,
            `\nSunblock · https://sunblock.app\nWeather: ${sourceCredit} · Not for life-safety use`
          ].join("\n"),
          high: roundedMax,
          low: roundedMin,
          bestWindow,
          unit: tempUnit
        });
      }
    }

    dailySummary.push({
      date: dateIso,
      high: foundTemps ? cleanZero(Math.round(maxTemp)) : null,
      low: foundTemps ? cleanZero(Math.round(minTemp)) : null,
      sunrise: sunriseStr,
      sunset: sunsetStr,
      daylight: daylightDur,
      bestWindow,
      briefing,
      peakUv: roundedPeakUv > 0 ? roundedPeakUv : null,
      precipProbMax: Number.isFinite(dayPrecipProbMax) ? Math.round(dayPrecipProbMax) : 0,
      precipSum: Number.isFinite(dayPrecipSum) ? Number(dayPrecipSum.toFixed(2)) : 0,
      aqiMax: dayMaxAqi >= 0 ? Math.round(dayMaxAqi) : null
    });

    if (!dateKey) continue;

    if (foundTemps) {
      const roundedMax = cleanZero(Math.round(maxTemp));
      const roundedMin = cleanZero(Math.round(minTemp));
      const highPrefix = isPolarNight ? "Daily high" : "Daytime high";
      const lowPrefix = isPolarNight ? "Daily low" : "Daytime low";

      const warmMs = hourlyUtcMs[warmestIdx];
      if (Number.isFinite(warmMs)) {
        const warmStart = calDateStr(times[warmestIdx]);
        const uvText = roundedPeakUv >= minUV ? ` · UV ${roundedPeakUv}` : "";
        const peakUvClock = peakUvIdx >= 0 ? formatLocalClock(times[peakUvIdx]) : "";
        const warmCode = hourly.weather_code?.[warmestIdx];
        const warmIsDay = hourly.is_day?.[warmestIdx];
        const warmFeels = Number.isFinite(hourly.apparent_temperature?.[warmestIdx])
          ? cleanZero(Math.round(hourly.apparent_temperature[warmestIdx]))
          : null;
        const warmWind = Number.isFinite(hourly.wind_speed_10m?.[warmestIdx])
          ? Math.round(hourly.wind_speed_10m[warmestIdx])
          : null;
        const warmWindDir = compassDirection(hourly.wind_direction_10m?.[warmestIdx]);
        const warmGust = Number.isFinite(hourly.wind_gusts_10m?.[warmestIdx])
          ? Math.round(hourly.wind_gusts_10m[warmestIdx])
          : null;

        const warmDesc = [`${highPrefix} · ${wmoLabel(warmCode, warmIsDay)}`];
        if (warmFeels !== null) warmDesc.push(`Feels like ${warmFeels}${tempUnit}`);
        if (roundedPeakUv > 0) {
          const uvStr = peakUvIdx !== warmestIdx && peakUvClock
            ? `Peak UV ${roundedPeakUv} at ${peakUvClock}`
            : `UV index ${roundedPeakUv}`;
          warmDesc.push(roundedPeakUv >= 6 ? `${uvStr} (SPF 30+)` : uvStr);
        }
        if (warmWind !== null) {
          const dirStr = warmWindDir ? ` ${warmWindDir}` : "";
          const gustStr = warmGust !== null && warmGust > warmWind + 6 ? `, gusts ${warmGust}` : "";
          warmDesc.push(`Wind ${warmWind} ${windUnit}${dirStr}${gustStr}`);
        }
        if (hasSunTimes) warmDesc.push(`Sun ${sunriseStr} – ${sunsetStr}`);
        if (bestWindow) warmDesc.push(`Best window: ${bestWindow}`);

        events.push({
          kind: "warm",
          uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-warm@sunblock.app`,
          start: warmStart,
          utcStart: calDateUTC(new Date(warmMs)),
          utcEnd: calDateUTC(new Date(warmMs + 60 * 60000)),
          duration: "PT1H",
          isoStart: times[warmestIdx],
          summary: `↑ ${roundedMax}${tempUnit} ${wmoji(warmCode, warmIsDay)}${uvText}`.replace(/\s+/g, " ").trim(),
          description: `${warmDesc.join(" · ")}\nSunblock · ${sourceCredit}`,
          temp: roundedMax,
          feelsLike: warmFeels,
          uv: roundedPeakUv,
          wind: warmWind,
          windUnit,
          sunrise: sunriseStr,
          sunset: sunsetStr,
          unit: tempUnit,
          weatherCode: warmCode,
          condition: wmoLabel(warmCode, warmIsDay)
        });
      }

      const coldMs = hourlyUtcMs[coldestIdx];
      if (coldestIdx !== warmestIdx && roundedMin !== roundedMax && Number.isFinite(coldMs)) {
        const coldStart = calDateStr(times[coldestIdx]);
        const coldCode = hourly.weather_code?.[coldestIdx];
        const coldIsDay = hourly.is_day?.[coldestIdx];
        const coldFeels = Number.isFinite(hourly.apparent_temperature?.[coldestIdx])
          ? cleanZero(Math.round(hourly.apparent_temperature[coldestIdx]))
          : null;
        const coldWind = Number.isFinite(hourly.wind_speed_10m?.[coldestIdx])
          ? Math.round(hourly.wind_speed_10m[coldestIdx])
          : null;
        const coldWindDir = compassDirection(hourly.wind_direction_10m?.[coldestIdx]);

        const coldDesc = [`${lowPrefix} · ${wmoLabel(coldCode, coldIsDay)}`];
        if (coldFeels !== null) coldDesc.push(`Feels like ${coldFeels}${tempUnit}`);
        if (coldWind !== null) coldDesc.push(`Wind ${coldWind} ${windUnit}${coldWindDir ? ` ${coldWindDir}` : ""}`);
        if (hasSunTimes) coldDesc.push(`Sun ${sunriseStr} – ${sunsetStr}`);

        events.push({
          kind: "cold",
          uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-cold@sunblock.app`,
          start: coldStart,
          utcStart: calDateUTC(new Date(coldMs)),
          utcEnd: calDateUTC(new Date(coldMs + 60 * 60000)),
          duration: "PT1H",
          isoStart: times[coldestIdx],
          summary: `↓ ${roundedMin}${tempUnit} ${wmoji(coldCode, coldIsDay)}`.replace(/\s+/g, " ").trim(),
          description: `${coldDesc.join(" · ")}\nSunblock · ${sourceCredit}`,
          temp: roundedMin,
          feelsLike: coldFeels,
          wind: coldWind,
          windUnit,
          sunrise: sunriseStr,
          sunset: sunsetStr,
          unit: tempUnit,
          weatherCode: coldCode,
          condition: wmoLabel(coldCode, coldIsDay)
        });
      }
    }

    if (includePrecip && peakPrecipIdx >= 0 && Number.isFinite(hourlyUtcMs[peakPrecipIdx])) {
      const pMs = hourlyUtcMs[peakPrecipIdx];
      const precipStart = calDateStr(times[peakPrecipIdx]);
      const precipCode = hourly.weather_code?.[peakPrecipIdx];
      const precipEmoji = wmoji(precipCode, hourly.is_day?.[peakPrecipIdx]) || "☔";
      const precipLabel = wmoLabel(precipCode, hourly.is_day?.[peakPrecipIdx]);
      const minRate = precipUnit === "mm" ? 0.2 : 0.01;
      const amtDecimals = precipUnit === "mm" ? 1 : 2;
      const amtRounded = hasQpf && peakPrecipAmt >= minRate ? `${peakPrecipAmt.toFixed(amtDecimals)} ${precipUnit}` : "";
      const isWinter = [56, 57, 66, 67, 71, 73, 75, 77, 85, 86].includes(precipCode);
      const tip = isWinter ? "Watch for slick roads" : ((peakPrecipProb >= 60 || (!hasPrecipProb && peakPrecipAmt >= (precipUnit === "mm" ? 1.0 : 0.04))) ? "Bring umbrella" : "");
      const descParts = [
        hasPrecipProb && peakPrecipProb > 0 ? `${precipLabel} (${Math.round(peakPrecipProb)}% chance)` : precipLabel,
        amtRounded ? `Peak ${amtRounded}` : "",
        hasQpf && dayPrecipSum > 0 ? `Day total ${dayPrecipSum.toFixed(amtDecimals)} ${precipUnit}` : "",
        tip
      ].filter(Boolean);
      const precipSummary = hasPrecipProb && peakPrecipProb > 0
        ? `${precipEmoji} ${Math.round(peakPrecipProb)}% ${precipLabel}`.trim()
        : `${precipEmoji} ${precipLabel}${amtRounded ? ` (${amtRounded})` : ""}`.trim();

      events.push({
        kind: "precip",
        uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-precip@sunblock.app`,
        start: precipStart,
        utcStart: calDateUTC(new Date(pMs)),
        utcEnd: calDateUTC(new Date(pMs + 60 * 60000)),
        duration: "PT1H",
        isoStart: times[peakPrecipIdx],
        summary: precipSummary,
        description: `${descParts.join(" · ")}\nSunblock · ${sourceCredit}`,
        precipProb: Math.round(peakPrecipProb),
        precipAmt: hasQpf ? Number(peakPrecipAmt.toFixed(2)) : 0,
        precipUnit,
        weatherCode: precipCode,
        condition: precipLabel
      });
    }

    if (includeWind && peakWindIdx >= 0 && Number.isFinite(hourlyUtcMs[peakWindIdx])) {
      const wMs = hourlyUtcMs[peakWindIdx];
      const windStart = calDateStr(times[peakWindIdx]);
      const roundedWind = Math.round(peakWindSpeed);
      const roundedGust = Math.round(peakWindGust);
      const windParts = [
        `Peak wind ${roundedWind} ${windUnit}${peakWindDir ? ` ${peakWindDir}` : ""}`,
        roundedGust > roundedWind + 5 ? `Gusts to ${roundedGust} ${windUnit}` : ""
      ].filter(Boolean);
      events.push({
        kind: "wind",
        uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-wind@sunblock.app`,
        start: windStart,
        utcStart: calDateUTC(new Date(wMs)),
        utcEnd: calDateUTC(new Date(wMs + 60 * 60000)),
        duration: "PT1H",
        isoStart: times[peakWindIdx],
        summary: `💨 ${roundedWind} ${windUnit}${peakWindDir ? ` ${peakWindDir}` : ""} Wind`,
        description: `${windParts.join(" · ")}\nSunblock · ${sourceCredit}`,
        wind: roundedWind,
        windUnit,
        condition: "Windy"
      });
    }

    if (Number.isFinite(minAqi) && peakAqiIdx >= 0 && peakAqi >= minAqi && Number.isFinite(hourlyUtcMs[peakAqiIdx])) {
      const aMs = hourlyUtcMs[peakAqiIdx];
      const aqiStart = calDateStr(times[peakAqiIdx]);
      const roundedAqi = Math.round(peakAqi);
      const cat = aqiCategory(roundedAqi);
      const aqiDesc = [`Peak US AQI ${roundedAqi} (${cat.full})`];
      if (peakPm25 !== null) aqiDesc.push(`PM2.5 ${peakPm25.toFixed(1)} µg/m³`);
      if (roundedAqi >= 151) aqiDesc.push("Limit prolonged outdoor exertion");

      events.push({
        kind: "aqi",
        uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-aqi@sunblock.app`,
        start: aqiStart,
        utcStart: calDateUTC(new Date(aMs)),
        utcEnd: calDateUTC(new Date(aMs + 60 * 60000)),
        duration: "PT1H",
        isoStart: times[peakAqiIdx],
        summary: `😷 AQI ${roundedAqi} · ${cat.short}`,
        description: `${aqiDesc.join(" · ")}\nSunblock · ${aqiCredit}`,
        aqi: roundedAqi,
        pm25: peakPm25 !== null ? Number(peakPm25.toFixed(1)) : null,
        condition: cat.full
      });
    }

    if (hasSunTimes && includeSun && sunsetIso) {
      const sunStart = calDateStr(sunsetIso);
      const sunUtc = localIsoToUtc(sunsetIso, tz);
      if (sunStart && sunUtc) {
        events.push({
          kind: "sun",
          uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-sunset@sunblock.app`,
          start: sunStart,
          utcStart: sunUtc,
          utcEnd: localIsoToUtc(sunsetIso, tz, 15 * 60000),
          duration: "PT15M",
          isoStart: sunsetIso,
          summary: `🌅 Sunset ${sunsetStr}`,
          description: sunriseStr ? `Sunrise ${sunriseStr} · Sunset ${sunsetStr}` : `Sunset ${sunsetStr}`,
          sunrise: sunriseStr,
          sunset: sunsetStr,
          condition: "Sunset"
        });
      }
    }
  }

  return {
    source: providerSource,
    location: address,
    latitude: Number(latKey),
    longitude: Number(lonKey),
    timezone: tz,
    tempUnit,
    windUnit,
    precipUnit,
    dailySummary,
    events
  };
}

function formatTideHeight(val, unitLabel) {
  if (!Number.isFinite(val)) return "";
  const decimals = unitLabel === "m" ? 2 : 1;
  const threshold = unitLabel === "m" ? 0.005 : 0.05;
  const clean = Math.abs(val) < threshold ? 0 : val;
  return `${clean.toFixed(decimals)} ${unitLabel}`;
}

// Build structured NOAA tide events + daily range summaries shared by /tide and tide.html.
// Supports GMT predictions (isGmt: true, DST-proof) as well as legacy lst_ldt predictions.
export function buildTideModel(predictions, options = {}) {
  const {
    station,
    stationId = station,
    loc,
    stationName = loc,
    timezone = "America/New_York",
    unitLabel = "ft",
    sourceUnits = unitLabel === "m" ? "metric" : "english",
    isGmt = false,
    includeNow = true,
    includeAllDay = true,
    mode = "all",
    maxDays = 14,
    nowDate = new Date()
  } = options;

  const id = stationId || station || "";
  const label = stationName || loc || id;
  const tz = sanitizeTimeZone(timezone, "America/New_York");
  const tideMode = parseTideMode(mode);
  const scaleFactor = sourceUnits === "metric" && unitLabel === "ft"
    ? 3.280839895
    : (sourceUnits === "english" && unitLabel === "m" ? 0.3048 : 1);

  const nowMs = nowDate.getTime();
  const nowLocalIso = formatNowInTimezone(tz, nowDate);
  const todayKey = nowLocalIso.slice(0, 10);

  let daySet = null;
  const dayKeys = [];
  if (Number.isFinite(maxDays) && maxDays > 0 && /^\d{4}-\d{2}-\d{2}$/.test(todayKey)) {
    daySet = new Set();
    for (let d = 0; d < maxDays; d++) {
      const dk = addDaysToDateKey(todayKey, d);
      daySet.add(dk);
      dayKeys.push(dk);
    }
  }

  // Normalize all predictions with exact UTC ms + local wall-clock ISO in station timezone.
  const normalized = [];
  for (const p of predictions || []) {
    if (!p?.t) continue;
    let utcMs;
    let localIso;
    if (isGmt) {
      utcMs = parseGmtTimestampMs(p.t);
      if (!Number.isFinite(utcMs)) continue;
      localIso = formatNowInTimezone(tz, new Date(utcMs));
    } else {
      localIso = p.t.replace(" ", "T");
      utcMs = localIsoToUtcMs(localIso, tz);
      if (!Number.isFinite(utcMs)) continue;
    }
    const rawNum = Number.parseFloat(p.v);
    const val = Number.isFinite(rawNum) ? rawNum * scaleFactor : NaN;
    normalized.push({
      rawT: p.t,
      type: p.type,
      isHigh: p.type === "H",
      isLow: p.type === "L",
      utcMs,
      localIso,
      dateKey: localIso.slice(0, 10),
      clock: formatLocalClock(localIso),
      val,
      heightText: formatTideHeight(val, unitLabel)
    });
  }

  const events = [];

  if (includeNow && normalized.length > 0) {
    const nextPred = normalized.find((p) => p.utcMs > nowMs);
    if (nextPred) {
      const stateWord = nextPred.isHigh ? "Rising" : "Falling";
      const nextWord = nextPred.isHigh ? "High" : "Low";
      const nowStart = calDateStr(nowLocalIso);
      if (nowStart) {
        events.push({
          kind: "now",
          uid: `sunblock-tide-${id}-now@sunblock.app`,
          start: nowStart,
          utcStart: calDateUTC(nowDate),
          utcEnd: calDateUTC(new Date(nowMs + 15 * 60000)),
          duration: "PT15M",
          isoStart: nowLocalIso,
          clock: formatLocalClock(nowLocalIso),
          summary: `${stateWord} → ${nextWord} ${nextPred.clock}`,
          description: `Tide currently ${stateWord.toLowerCase()} toward ${nextWord.toLowerCase()} tide at ${nextPred.clock}${nextPred.heightText ? ` (${nextPred.heightText}, MLLW)` : ""} · NOAA Station ${id}\nSunblock · Not for navigation`,
          type: stateWord,
          height: nextPred.heightText,
          heightText: nextPred.heightText,
          unit: unitLabel,
          stationId: id,
          stationName: label
        });
      }
    }
  }

  const byDay = new Map();
  for (const curr of normalized) {
    if (daySet && !daySet.has(curr.dateKey)) continue;
    let arr = byDay.get(curr.dateKey);
    if (!arr) {
      arr = [];
      byDay.set(curr.dateKey, arr);
    }
    arr.push(curr);
  }

  const dailySummary = [];
  for (const dk of dayKeys) {
    const list = byDay.get(dk) || [];
    const highs = list.filter((p) => p.isHigh && Number.isFinite(p.val)).map((p) => p.val);
    const lows = list.filter((p) => p.isLow && Number.isFinite(p.val)).map((p) => p.val);
    const maxHigh = highs.length ? Math.max(...highs) : null;
    const minLow = lows.length ? Math.min(...lows) : null;

    let briefing = null;
    if (list.length > 0 && (maxHigh !== null || minLow !== null)) {
      const schedule = list.map((p) => {
        const arrow = p.isHigh ? "↑ High" : "↓ Low ";
        return `${p.clock.padStart(8, " ")}  ${arrow}  ${p.heightText}`;
      });
      const highText = maxHigh !== null ? `H ${formatTideHeight(maxHigh, unitLabel)}` : "";
      const lowText = minLow !== null ? `L ${formatTideHeight(minLow, unitLabel)}` : "";
      const summaryText = `🌊 ${[highText, lowText].filter(Boolean).join(" · ")}`;
      const rangeHeader = maxHigh !== null && minLow !== null
        ? `Tidal range ${formatTideHeight(maxHigh - minLow, unitLabel)} (MLLW) · NOAA Station ${id}`
        : `NOAA Station ${id} (MLLW)`;
      const descText = `${rangeHeader}\n\n${schedule.join("\n")}\n\nSunblock · https://sunblock.app/tide.html\nData: NOAA CO-OPS · Not for navigation`;
      briefing = {
        kind: "allday",
        isoStart: `${dk}T00:00`,
        summary: summaryText,
        description: descText
      };

      if (includeAllDay) {
        const dateStart = dk.replace(/-/g, "");
        const dateEnd = addDaysToDateKey(dk, 1).replace(/-/g, "");
        events.push({
          kind: "allday",
          allDay: true,
          uid: `sunblock-tide-${id}-${dateStart}-summary@sunblock.app`,
          dateStart,
          dateEnd,
          start: `${dateStart}T000000`,
          isoStart: `${dk}T00:00`,
          summary: summaryText,
          description: descText,
          unit: unitLabel
        });
      }
    }

    dailySummary.push({
      date: dk,
      maxHigh,
      minLow,
      briefing
    });
  }

  for (let i = 0; i < normalized.length; i++) {
    const curr = normalized[i];
    if (daySet && !daySet.has(curr.dateKey)) continue;
    if (tideMode === "high" && !curr.isHigh) continue;
    if (tideMode === "low" && !curr.isLow) continue;

    const start = calDateStr(curr.localIso);
    if (!start) continue;

    const typeLabel = curr.isHigh ? "High" : curr.isLow ? "Low" : String(curr.type || "Tide");
    const arrow = curr.isHigh ? "↑" : curr.isLow ? "↓" : "";
    const next = normalized[i + 1];
    let description = `NOAA Station ${id} · MLLW datum`;
    if (next) {
      const nextLabel = next.isHigh ? "High" : next.isLow ? "Low" : next.type;
      description = `Next ${nextLabel} tide at ${next.clock}${next.heightText ? ` (${next.heightText})` : ""} · ${description}`;
    }

    const utcStart = calDateUTC(new Date(curr.utcMs));
    events.push({
      kind: curr.isHigh ? "high" : "low",
      uid: `sunblock-tide-${id}-${utcStart}@sunblock.app`,
      start,
      utcStart,
      utcEnd: calDateUTC(new Date(curr.utcMs + 30 * 60000)),
      duration: "PT30M",
      isoStart: curr.localIso,
      clock: curr.clock,
      summary: `${arrow} ${typeLabel} ${curr.heightText}`.replace(/\s+/g, " ").trim(),
      description: `${description}\nSunblock · Not for navigation`,
      type: typeLabel,
      height: Number.isFinite(curr.val) ? curr.val : null,
      heightText: curr.heightText,
      unit: unitLabel,
      stationId: id,
      stationName: label
    });
  }

  return {
    station: id,
    stationId: id,
    location: label,
    stationName: label,
    timezone: tz,
    unitLabel,
    mode: tideMode,
    includeNow,
    dailySummary,
    events
  };
}
