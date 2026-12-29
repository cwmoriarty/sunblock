// Shared zero-dependency ESM weather, NWS alert, AQI, NOAA tide, and RFC 5545 .ics engine.
// Imported identically by both the Cloudflare Worker (worker.js) and browser preview (sunblock-core.js).

const utf8Encoder = new TextEncoder();
const tzFormatterCache = new Map();
const graphemeSegmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("en", { granularity: "grapheme" })
  : null;

function utf8ByteLength(str) {
  return utf8Encoder.encode(str).length;
}

function getTzFormatter(timeZone) {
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
// Two-pass offset refinement handles DST spring-forward and fall-back transitions accurately.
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

export function cleanZero(num) {
  return Object.is(num, -0) || num === 0 ? 0 : num;
}

export function isUsCoordinates(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= 17 && lat <= 72 && lon >= -180 && lon <= -64;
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

export function sanitizeTimeZone(value, fallback = "UTC") {
  const trimmed = String(value ?? "").trim();
  return /^[A-Za-z0-9/_+-]{1,64}$/.test(trimmed) ? trimmed : fallback;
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

export function sanitizeSingleLine(value, maxLen = 120) {
  return String(value ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}

export function escapeIcsText(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

// Fold a single iCalendar content line to <= 75 UTF-8 octets per RFC 5545 §3.1
// without splitting grapheme clusters (such as emoji + variation selector sequences).
export function foldIcsLine(line) {
  const str = String(line ?? "");
  if (utf8ByteLength(str) <= 75) return str;

  const chunks = [];
  let current = "";
  let currentBytes = 0;

  const segments = graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(str), (s) => s.segment)
    : Array.from(str);

  for (const segment of segments) {
    const segBytes = utf8ByteLength(segment);
    if (currentBytes + segBytes > 75 && current.length > 0) {
      chunks.push(current);
      current = " " + segment;
      currentBytes = 1 + segBytes;
    } else {
      current += segment;
      currentBytes += segBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.join("\r\n");
}

export function serializeIcs(lines) {
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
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

export function normalizeNwsAlerts(alertData, timeZone, latKey = "0.00", lonKey = "0.00") {
  const features = Array.isArray(alertData?.features) ? alertData.features : [];
  const seen = new Set();
  const candidates = [];

  for (const f of features) {
    const p = f?.properties;
    if (!p || !p.event) continue;
    if (p.status && p.status !== "Actual") continue;
    const rank = NWS_SEVERITY_RANK[p.severity] || 0;
    if (rank <= 0) continue;
    const eventName = sanitizeSingleLine(p.event, 80);
    if (!eventName || seen.has(eventName)) continue;

    const startDate = new Date(p.onset || p.effective || "");
    const endDate = new Date(p.ends || p.expires || "");
    if (!Number.isFinite(startDate.getTime())) continue;
    const endMs = Number.isFinite(endDate.getTime()) && endDate.getTime() > startDate.getTime()
      ? endDate.getTime()
      : startDate.getTime() + 3600000;

    seen.add(eventName);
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
    const utcStart = calDateUTC(startDate);
    const utcEnd = calDateUTC(new Date(endMs));
    candidates.push({
      rank,
      event: {
        kind: "alert",
        uid: `sunblock-nws-${latKey}-${lonKey}-${slug}-${utcStart.slice(0, 8)}@sunblock.app`,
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

const COMPASS_DEGREES = {
  N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
  S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5
};

function nwsShortForecastToWmo(text) {
  const s = String(text || "").toLowerCase();
  if (/thunder|t-storm|tstm/.test(s)) return 95;
  if (/freezing rain|sleet|ice pellets/.test(s)) return 66;
  if (/freezing drizzle/.test(s)) return 56;
  if (/heavy snow|blizzard/.test(s)) return 75;
  if (/snow shower/.test(s)) return 85;
  if (/light snow|flurr/.test(s)) return 71;
  if (/snow/.test(s)) return 73;
  if (/heavy rain/.test(s)) return 65;
  if (/shower/.test(s)) return 80;
  if (/drizzle/.test(s)) return 51;
  if (/light rain/.test(s)) return 61;
  if (/rain/.test(s)) return 63;
  if (/fog|mist|haze|smoke/.test(s)) return 45;
  if (/overcast|cloudy/.test(s) && !/partly/.test(s)) return 3;
  if (/partly/.test(s)) return 2;
  if (/mostly (sunny|clear)/.test(s)) return 1;
  if (/sunny|clear|fair/.test(s)) return 0;
  return 2;
}

function parseNwsWindKmh(windSpeedStr) {
  const nums = String(windSpeedStr || "").match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length === 0) return 0;
  const maxVal = Math.max(...nums.map(Number));
  if (!Number.isFinite(maxVal)) return 0;
  return /km\/?h/i.test(String(windSpeedStr)) ? maxVal : maxVal * 1.60934;
}

function estimateApparentTempC(tempC, windKmh, rhPct) {
  if (!Number.isFinite(tempC)) return tempC;
  if (tempC <= 10 && windKmh >= 4.8) {
    return 13.12 + 0.6215 * tempC - 11.37 * (windKmh ** 0.16) + 0.3965 * tempC * (windKmh ** 0.16);
  }
  if (tempC >= 27 && Number.isFinite(rhPct) && rhPct >= 40) {
    const tf = (tempC * 9) / 5 + 32;
    const hiF = -42.379 + 2.04901523 * tf + 10.14333127 * rhPct - 0.22475541 * tf * rhPct -
      0.00683783 * tf * tf - 0.05481717 * rhPct * rhPct + 0.00122874 * tf * tf * rhPct +
      0.00085282 * tf * rhPct * rhPct - 0.00000199 * tf * tf * rhPct * rhPct;
    return ((hiF - 32) * 5) / 9;
  }
  return tempC;
}

// Convert NOAA/NWS hourly forecast periods (public domain US data) into Open-Meteo metric format
// so buildWeatherModel renders identical briefings when Open-Meteo is unavailable or US_WEATHER_PROVIDER="nws".
export function normalizeNwsHourlyForecast(periods, timeZone = "America/New_York") {
  const list = Array.isArray(periods) ? periods.filter((p) => p && typeof p.startTime === "string") : [];
  const tz = sanitizeTimeZone(timeZone, "America/New_York");

  const times = [];
  const temps = [];
  const appTemps = [];
  const pProbs = [];
  const pAmts = [];
  const isDays = [];
  const uvs = [];
  const codes = [];
  const winds = [];
  const gusts = [];
  const dirs = [];

  const dailyMap = new Map();

  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const localIso = p.startTime.slice(0, 16);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localIso)) continue;
    const rawTemp = Number(p.temperature);
    const tempC = Number.isFinite(rawTemp)
      ? (String(p.temperatureUnit || "F").toUpperCase() === "C" ? rawTemp : ((rawTemp - 32) * 5) / 9)
      : NaN;
    const windKmh = parseNwsWindKmh(p.windSpeed);
    const rh = Number(p.relativeHumidity?.value);
    const appC = estimateApparentTempC(tempC, windKmh, rh);
    const prob = Math.max(0, Math.min(100, Number(p.probabilityOfPrecipitation?.value ?? 0) || 0));
    const code = nwsShortForecastToWmo(p.shortForecast);
    const isPrecipCode = code >= 51;
    const estMm = isPrecipCode && prob >= 45 ? 0.5 : 0;
    const dayFlag = p.isDaytime ? 1 : 0;
    const dirDeg = COMPASS_DEGREES[String(p.windDirection || "").trim().toUpperCase()] ?? NaN;

    times.push(localIso);
    temps.push(tempC);
    appTemps.push(appC);
    pProbs.push(prob);
    pAmts.push(estMm);
    isDays.push(dayFlag);
    uvs.push(0);
    codes.push(code);
    winds.push(windKmh);
    gusts.push(windKmh);
    dirs.push(dirDeg);

    const dKey = localIso.slice(0, 10);
    let dEntry = dailyMap.get(dKey);
    if (!dEntry) {
      dEntry = { sunrise: "", sunset: "", precipProbMax: 0, precipSum: 0 };
      dailyMap.set(dKey, dEntry);
    }
    if (prob > dEntry.precipProbMax) dEntry.precipProbMax = prob;
    dEntry.precipSum += estMm;
    if (i > 0) {
      const prev = list[i - 1];
      if (!prev.isDaytime && p.isDaytime && !dEntry.sunrise) dEntry.sunrise = localIso;
      if (prev.isDaytime && !p.isDaytime && !dEntry.sunset) dEntry.sunset = localIso;
    }
  }

  const dailyTime = Array.from(dailyMap.keys());
  const current = times.length > 0
    ? {
        time: times[0],
        temperature_2m: temps[0],
        apparent_temperature: appTemps[0],
        is_day: isDays[0],
        weather_code: codes[0],
        wind_speed_10m: winds[0],
        wind_gusts_10m: gusts[0]
      }
    : undefined;

  return {
    timezone: tz,
    source: "noaa-nws",
    current_units: { temperature_2m: "°C", apparent_temperature: "°C", wind_speed_10m: "km/h", wind_gusts_10m: "km/h" },
    hourly_units: { temperature_2m: "°C", apparent_temperature: "°C", wind_speed_10m: "km/h", wind_gusts_10m: "km/h", precipitation: "mm" },
    daily_units: { precipitation_sum: "mm" },
    current,
    hourly: {
      time: times,
      temperature_2m: temps,
      apparent_temperature: appTemps,
      precipitation_probability: pProbs,
      precipitation: pAmts,
      is_day: isDays,
      uv_index: uvs,
      weather_code: codes,
      wind_speed_10m: winds,
      wind_gusts_10m: gusts,
      wind_direction_10m: dirs
    },
    daily: {
      time: dailyTime,
      sunrise: dailyTime.map((k) => dailyMap.get(k).sunrise),
      sunset: dailyTime.map((k) => dailyMap.get(k).sunset),
      precipitation_sum: dailyTime.map((k) => dailyMap.get(k).precipSum),
      precipitation_probability_max: dailyTime.map((k) => dailyMap.get(k).precipProbMax)
    }
  };
}

// Convert a cached metric Open-Meteo payload to Imperial (°F, mph, in) in <0.1 ms so
// metric and imperial requests share a single upstream API call and cache entry.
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
  const endIdx = slice[slice.length - 1].i + 1;
  const endClock = hourly.time[endIdx]
    ? formatLocalClock(hourly.time[endIdx])
    : formatLocalClock(hourly.time[slice[slice.length - 1].i]);
  const minT = cleanZero(Math.round(Math.min(...slice.map((x) => x.temp))));
  const maxT = cleanZero(Math.round(Math.max(...slice.map((x) => x.temp))));
  const tempRange = minT === maxT ? `${maxT}${tempUnit}` : `${minT}–${maxT}${tempUnit}`;
  const sunnyHours = slice.filter((x) => x.code === 0 || x.code === 1).length;
  const skyWord = sunnyHours >= Math.ceil(slice.length / 2) ? "sunny" : "dry";
  return `${startClock} – ${endClock} (${tempRange}, ${skyWord})`;
}

// Build structured weather events + daily briefings from an Open-Meteo response.
// Groups hourly entries by local YYYY-MM-DD so 23h/25h DST transitions never shift days.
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
    maxDays = 14
  } = options;

  const tz = sanitizeTimeZone(forecastData.timezone, "UTC");
  const tempUnit = forecastData.current_units?.temperature_2m || forecastData.hourly_units?.temperature_2m || "°F";
  const rawWindUnit = forecastData.current_units?.wind_speed_10m || forecastData.hourly_units?.wind_speed_10m || "mph";
  const windUnit = rawWindUnit === "mp/h" ? "mph" : rawWindUnit;
  const precipUnit = forecastData.hourly_units?.precipitation || forecastData.daily_units?.precipitation_sum || "in";
  const windThreshold = windUnit === "km/h" ? 32 : 20;
  const latKey = Number(latitude || 0).toFixed(2);
  const lonKey = Number(longitude || 0).toFixed(2);

  const hourly = forecastData.hourly || { time: [] };
  const daily = forecastData.daily || {};
  const events = [];
  const dailySummary = [];

  if (verbose) {
    const maxHours = Math.min(48, hourly.time.length - 1);
    const seenUids = new Set();
    for (let i = 0; i < maxHours; i++) {
      const start = calDateStr(hourly.time[i]);
      const end = calDateStr(hourly.time[i + 1]);
      const utcStart = localIsoToUtc(hourly.time[i], tz);
      const utcEnd = localIsoToUtc(hourly.time[i + 1], tz);
      const temp = cleanZero(Math.round(hourly.temperature_2m[i]));
      const code = hourly.weather_code?.[i];
      const isDay = hourly.is_day?.[i];
      let uid = `sunblock-cal-${latKey}-${lonKey}-${utcStart || start}-hr@sunblock.app`;
      if (seenUids.has(uid)) {
        uid = `sunblock-cal-${latKey}-${lonKey}-${utcStart || start}-${i}-hr@sunblock.app`;
      }
      seenUids.add(uid);
      events.push({
        kind: "hourly",
        uid,
        start,
        end,
        utcStart,
        utcEnd,
        isoStart: hourly.time[i],
        summary: `${temp}${tempUnit} ${wmoji(code, isDay)}`.trim(),
        description: `${wmoLabel(code, isDay)}`,
        temp,
        unit: tempUnit,
        weatherCode: code
      });
    }
    return {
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

  if (includeNow && forecastData.current && forecastData.current.time) {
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

    events.push({
      kind: "now",
      uid: `sunblock-cal-${latKey}-${lonKey}-now@sunblock.app`,
      start: calDateStr(forecastData.current.time),
      utcStart: localIsoToUtc(forecastData.current.time, tz),
      utcEnd: localIsoToUtc(forecastData.current.time, tz, 15 * 60000),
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

  if (alertsData) {
    for (const alertEv of normalizeNwsAlerts(alertsData, tz, latKey, lonKey)) {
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
    const isPolarNight = daylightCount === 0;
    const isMidnightSun = daylightCount > 0 && daylightCount >= indices.length;
    // Mid-latitude days (>= 6h daylight) track daytime high/low; polar night and
    // subarctic winter days (< 6h daylight, e.g. Reykjavik/Tromso) track waking hours (6 AM-9 PM).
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
        const pAmt = Number(hourly.precipitation?.[i] ?? hourly.rain?.[i] ?? 0);
        if (pProb >= 45 && pAmt > 0 && (pProb > peakPrecipProb || (pProb === peakPrecipProb && pAmt > peakPrecipAmt))) {
          peakPrecipProb = pProb;
          peakPrecipAmt = pAmt;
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
    const dayPrecipSum = Number(daily.precipitation_sum?.[dIdx] ?? 0);
    const dayPrecipProbMax = Number(daily.precipitation_probability_max?.[dIdx] ?? 0);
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
        bannerParts.push(`${Math.round(peakPrecipProb)}% ${isSnow ? "snow" : "rain"}`);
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
      const rainLine = dayPrecipProbMax > 0
        ? `Precip ${Math.round(dayPrecipProbMax)}%${dayPrecipSum > 0 ? ` (${dayPrecipSum.toFixed(2)} ${precipUnit})` : ""}`
        : "Dry (0% precip)";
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
            "\nSunblock · https://sunblock.app\nWeather: Open-Meteo (CC BY 4.0) · Not for life-safety use"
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
        utcStart: localIsoToUtc(times[warmestIdx], tz),
        utcEnd: localIsoToUtc(times[warmestIdx], tz, 60 * 60000),
        duration: "PT1H",
        isoStart: times[warmestIdx],
        summary: `↑ ${roundedMax}${tempUnit} ${wmoji(warmCode, warmIsDay)}${uvText}`.replace(/\s+/g, " ").trim(),
        description: `${warmDesc.join(" · ")}\nSunblock · Open-Meteo (CC BY 4.0)`,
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

      if (coldestIdx !== warmestIdx && roundedMin !== roundedMax) {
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
          utcStart: localIsoToUtc(times[coldestIdx], tz),
          utcEnd: localIsoToUtc(times[coldestIdx], tz, 60 * 60000),
          duration: "PT1H",
          isoStart: times[coldestIdx],
          summary: `↓ ${roundedMin}${tempUnit} ${wmoji(coldCode, coldIsDay)}`.replace(/\s+/g, " ").trim(),
          description: `${coldDesc.join(" · ")}\nSunblock · Open-Meteo (CC BY 4.0)`,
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

    if (includePrecip && peakPrecipIdx >= 0) {
      const precipStart = calDateStr(times[peakPrecipIdx]);
      const precipCode = hourly.weather_code?.[peakPrecipIdx];
      const precipEmoji = wmoji(precipCode, hourly.is_day?.[peakPrecipIdx]) || "☔";
      const precipLabel = wmoLabel(precipCode, hourly.is_day?.[peakPrecipIdx]);
      const minRate = precipUnit === "mm" ? 0.2 : 0.01;
      const amtRounded = peakPrecipAmt >= minRate ? `${peakPrecipAmt.toFixed(2)} ${precipUnit}` : "";
      const isWinter = [56, 57, 66, 67, 71, 73, 75, 77, 85, 86].includes(precipCode);
      const tip = isWinter ? "Watch for slick roads" : (peakPrecipProb >= 60 ? "Bring umbrella" : "");
      const descParts = [
        `${precipLabel} (${Math.round(peakPrecipProb)}% chance)`,
        amtRounded ? `Peak rate ${amtRounded}/hr` : "",
        dayPrecipSum > 0 ? `Day total ${dayPrecipSum.toFixed(2)} ${precipUnit}` : "",
        tip
      ].filter(Boolean);

      events.push({
        kind: "precip",
        uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-precip@sunblock.app`,
        start: precipStart,
        utcStart: localIsoToUtc(times[peakPrecipIdx], tz),
        utcEnd: localIsoToUtc(times[peakPrecipIdx], tz, 60 * 60000),
        duration: "PT1H",
        isoStart: times[peakPrecipIdx],
        summary: `${precipEmoji} ${Math.round(peakPrecipProb)}% ${precipLabel}`.trim(),
        description: `${descParts.join(" · ")}\nSunblock · Open-Meteo (CC BY 4.0)`,
        precipProb: Math.round(peakPrecipProb),
        precipAmt: Number(peakPrecipAmt.toFixed(2)),
        precipUnit,
        weatherCode: precipCode,
        condition: precipLabel
      });
    }

    if (includeWind && peakWindIdx >= 0) {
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
        utcStart: localIsoToUtc(times[peakWindIdx], tz),
        utcEnd: localIsoToUtc(times[peakWindIdx], tz, 60 * 60000),
        duration: "PT1H",
        isoStart: times[peakWindIdx],
        summary: `💨 ${roundedWind} ${windUnit}${peakWindDir ? ` ${peakWindDir}` : ""} Wind`,
        description: `${windParts.join(" · ")}\nSunblock · Open-Meteo (CC BY 4.0)`,
        wind: roundedWind,
        windUnit,
        condition: "Windy"
      });
    }

    if (Number.isFinite(minAqi) && peakAqiIdx >= 0 && peakAqi >= minAqi) {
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
        utcStart: localIsoToUtc(times[peakAqiIdx], tz),
        utcEnd: localIsoToUtc(times[peakAqiIdx], tz, 60 * 60000),
        duration: "PT1H",
        isoStart: times[peakAqiIdx],
        summary: `😷 AQI ${roundedAqi} · ${cat.short}`,
        description: `${aqiDesc.join(" · ")}\nSunblock · Open-Meteo (CC BY 4.0)`,
        aqi: roundedAqi,
        pm25: peakPm25 !== null ? Number(peakPm25.toFixed(1)) : null,
        condition: cat.full
      });
    }

    if (hasSunTimes && includeSun && sunsetIso) {
      const sunStart = calDateStr(sunsetIso);
      if (sunStart) {
        events.push({
          kind: "sun",
          uid: `sunblock-cal-${latKey}-${lonKey}-${dateKey}-sunset@sunblock.app`,
          start: sunStart,
          utcStart: localIsoToUtc(sunsetIso, tz),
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

export function buildWeatherIcs(model, address, nowDate = new Date()) {
  const dtstamp = calDateUTC(nowDate);
  const tz = sanitizeTimeZone(model.timezone, "UTC");
  const escapedLocation = escapeIcsText(address);
  const calName = escapeIcsText(`Sunblock (${address})`);

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Sunblock//0.6a//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `NAME:${calName}`,
    `X-WR-CALNAME:${calName}`,
    `X-WR-CALDESC:${escapeIcsText("Daily weather briefings by Sunblock (sunblock.app). Weather data by Open-Meteo (CC BY 4.0). Informational only; not for life-safety use.")}`,
    `X-WR-TIMEZONE:${tz}`,
    "COLOR:#2d6a4f",
    "X-APPLE-CALENDAR-COLOR:#2d6a4f",
    "X-PUBLISHED-TTL:PT1H",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H"
  ];

  for (const ev of model.events) {
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${ev.uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    if (ev.allDay && ev.dateStart && ev.dateEnd) {
      lines.push(`DTSTART;VALUE=DATE:${ev.dateStart}`);
      lines.push(`DTEND;VALUE=DATE:${ev.dateEnd}`);
    } else {
      lines.push(ev.utcStart ? `DTSTART:${ev.utcStart}` : `DTSTART;TZID=${tz}:${ev.start}`);
      if (ev.utcEnd) {
        lines.push(`DTEND:${ev.utcEnd}`);
      } else if (ev.end) {
        lines.push(`DTEND;TZID=${tz}:${ev.end}`);
      } else if (ev.duration) {
        lines.push(`DURATION:${ev.duration}`);
      }
    }
    lines.push(`SUMMARY:${escapeIcsText(ev.summary)}`);
    if (ev.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(ev.description)}`);
    }
    lines.push(`LOCATION:${escapedLocation}`);
    lines.push("URL:https://sunblock.app");
    lines.push("CATEGORIES:WEATHER");
    lines.push("CLASS:PUBLIC");
    lines.push("TRANSP:TRANSPARENT");
    lines.push("STATUS:CONFIRMED");
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return serializeIcs(lines);
}

// Build structured NOAA tide events + daily range summaries shared by /tide and tide.html.
export function buildTideModel(predictions, options = {}) {
  const {
    station,
    stationId = station,
    loc,
    stationName = loc,
    timezone = "America/New_York",
    unitLabel = "ft",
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
  const events = [];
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

  if (includeNow && Array.isArray(predictions) && predictions.length > 0) {
    const nextPred = predictions.find((p) => p?.t && p.t.replace(" ", "T") > nowLocalIso);
    if (nextPred) {
      const nextIsHigh = nextPred.type === "H";
      const stateWord = nextIsHigh ? "Rising" : "Falling";
      const nextWord = nextIsHigh ? "High" : "Low";
      const nextClock = formatLocalClock(nextPred.t);
      const nextVal = Number.parseFloat(nextPred.v);
      const cleanNext = Number.isFinite(nextVal) ? (Math.abs(nextVal) < 0.05 ? 0 : nextVal) : NaN;
      const nextHeight = Number.isFinite(cleanNext) ? `${cleanNext.toFixed(1)} ${unitLabel}` : "";
      const nowStart = calDateStr(nowLocalIso);
      if (nowStart) {
        events.push({
          kind: "now",
          uid: `sunblock-tide-${id}-now@sunblock.app`,
          start: nowStart,
          utcStart: localIsoToUtc(nowLocalIso, tz),
          utcEnd: localIsoToUtc(nowLocalIso, tz, 15 * 60000),
          duration: "PT15M",
          isoStart: nowLocalIso,
          clock: formatLocalClock(nowLocalIso),
          summary: `${stateWord} → ${nextWord} ${nextClock}`,
          description: `Tide currently ${stateWord.toLowerCase()} toward ${nextWord.toLowerCase()} tide at ${nextClock}${nextHeight ? ` (${nextHeight}, MLLW)` : ""} · NOAA Station ${id}\nSunblock · Not for navigation`,
          type: stateWord,
          height: nextHeight,
          heightText: nextHeight,
          unit: unitLabel,
          stationId: id,
          stationName: label
        });
      }
    }
  }

  const byDay = new Map();
  for (const curr of predictions || []) {
    if (!curr?.t) continue;
    const isoStart = curr.t.replace(" ", "T");
    const dk = isoStart.slice(0, 10);
    if (daySet && !daySet.has(dk)) continue;
    let arr = byDay.get(dk);
    if (!arr) {
      arr = [];
      byDay.set(dk, arr);
    }
    arr.push(curr);
  }

  const dailySummary = [];
  for (const dk of dayKeys) {
    const list = byDay.get(dk) || [];
    const highs = list.filter((p) => p.type === "H").map((p) => Number.parseFloat(p.v)).filter(Number.isFinite);
    const lows = list.filter((p) => p.type === "L").map((p) => Number.parseFloat(p.v)).filter(Number.isFinite);
    const maxHigh = highs.length ? Math.max(...highs) : null;
    const minLow = lows.length ? Math.min(...lows) : null;

    let briefing = null;
    if (maxHigh !== null && minLow !== null) {
      const swing = maxHigh - minLow;
      const schedule = list.map((p) => {
        const arrow = p.type === "H" ? "↑ High" : "↓ Low ";
        const vNum = Number.parseFloat(p.v);
        const vStr = Number.isFinite(vNum) ? `${(Math.abs(vNum) < 0.05 ? 0 : vNum).toFixed(1)} ${unitLabel}` : "";
        return `${formatLocalClock(p.t).padStart(8, " ")}  ${arrow}  ${vStr}`;
      });
      const summaryText = `🌊 H ${maxHigh.toFixed(1)} ${unitLabel} · L ${minLow.toFixed(1)} ${unitLabel}`;
      const descText = `Tidal range ${swing.toFixed(1)} ${unitLabel} (MLLW) · NOAA Station ${id}\n\n${schedule.join("\n")}\n\nSunblock · https://sunblock.app/tide.html\nData: NOAA CO-OPS · Not for navigation`;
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

  for (let i = 0; i < (predictions || []).length; i++) {
    const curr = predictions[i];
    if (!curr?.t) continue;
    const isoStart = curr.t.replace(" ", "T");
    if (daySet && !daySet.has(isoStart.slice(0, 10))) continue;

    const isHigh = curr.type === "H";
    const isLow = curr.type === "L";
    if (tideMode === "high" && !isHigh) continue;
    if (tideMode === "low" && !isLow) continue;

    const start = calDateStr(isoStart);
    if (!start) continue;

    const typeLabel = isHigh ? "High" : isLow ? "Low" : String(curr.type || "Tide");
    const arrow = isHigh ? "↑" : isLow ? "↓" : "";
    const heightNum = Number.parseFloat(curr.v);
    const cleanHeight = Number.isFinite(heightNum) ? (Math.abs(heightNum) < 0.05 ? 0 : heightNum) : NaN;
    const heightStr = Number.isFinite(cleanHeight) ? cleanHeight.toFixed(1) : String(curr.v || "");
    const heightText = heightStr ? `${heightStr} ${unitLabel}` : "";
    const clock = formatLocalClock(isoStart);

    const next = predictions[i + 1];
    let description = `NOAA Station ${id} · MLLW datum`;
    if (next?.t) {
      const nextLabel = next.type === "H" ? "High" : next.type === "L" ? "Low" : next.type;
      const nextVal = Number.parseFloat(next.v);
      const nextHeight = Number.isFinite(nextVal) ? `${(Math.abs(nextVal) < 0.05 ? 0 : nextVal).toFixed(1)} ${unitLabel}` : "";
      const nextClock = formatLocalClock(next.t);
      description = `Next ${nextLabel} tide at ${nextClock}${nextHeight ? ` (${nextHeight})` : ""} · ${description}`;
    }

    events.push({
      kind: isHigh ? "high" : "low",
      uid: `sunblock-tide-${id}-${curr.t.replace(/[^0-9]/g, "")}@sunblock.app`,
      start,
      utcStart: localIsoToUtc(isoStart, tz),
      utcEnd: localIsoToUtc(isoStart, tz, 30 * 60000),
      duration: "PT30M",
      isoStart,
      clock,
      summary: `${arrow} ${typeLabel} ${heightText}`.replace(/\s+/g, " ").trim(),
      description: `${description}\nSunblock · Not for navigation`,
      type: typeLabel,
      height: Number.isFinite(cleanHeight) ? cleanHeight : null,
      heightText,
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

export function buildTideIcs(model, nowDate = new Date()) {
  const dtstamp = calDateUTC(nowDate);
  const tz = sanitizeTimeZone(model.timezone, "America/New_York");
  const calLabel = model.location || model.station;
  const escapedLoc = escapeIcsText(calLabel);
  const calName = escapeIcsText(`Sunblock Tides (${calLabel})`);

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Sunblock Tides//0.6a//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `NAME:${calName}`,
    `X-WR-CALNAME:${calName}`,
    `X-WR-CALDESC:${escapeIcsText("NOAA harmonic tide predictions by Sunblock (sunblock.app/tide.html). Informational only; not for marine navigation.")}`,
    `X-WR-TIMEZONE:${tz}`,
    "COLOR:#0071a4",
    "X-APPLE-CALENDAR-COLOR:#0071a4",
    "X-PUBLISHED-TTL:PT6H",
    "REFRESH-INTERVAL;VALUE=DURATION:PT6H"
  ];

  for (const ev of model.events) {
    lines.push("BEGIN:VEVENT", `UID:${ev.uid}`, `DTSTAMP:${dtstamp}`);
    if (ev.allDay && ev.dateStart && ev.dateEnd) {
      lines.push(`DTSTART;VALUE=DATE:${ev.dateStart}`, `DTEND;VALUE=DATE:${ev.dateEnd}`);
    } else {
      lines.push(ev.utcStart ? `DTSTART:${ev.utcStart}` : `DTSTART;TZID=${tz}:${ev.start}`);
      if (ev.utcEnd) {
        lines.push(`DTEND:${ev.utcEnd}`);
      } else if (ev.duration) {
        lines.push(`DURATION:${ev.duration}`);
      }
    }
    lines.push(
      `SUMMARY:${escapeIcsText(ev.summary)}`,
      `DESCRIPTION:${escapeIcsText(ev.description)}`,
      `LOCATION:${escapedLoc}`,
      "URL:https://sunblock.app/tide.html",
      "CATEGORIES:TIDES",
      "CLASS:PUBLIC",
      "TRANSP:TRANSPARENT",
      "STATUS:CONFIRMED",
      "END:VEVENT"
    );
  }

  lines.push("END:VCALENDAR");
  return serializeIcs(lines);
}
