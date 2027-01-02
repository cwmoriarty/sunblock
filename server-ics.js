// Worker-only RFC 5545 iCalendar serializer, NOAA astronomical solar calculator,
// and NOAA/NWS hourly forecast normalizer. Not shipped to browsers.

import {
  calDateUTC,
  formatNowInTimezone,
  sanitizeTimeZone
} from "./public/sunblock-engine.js";

const utf8Encoder = new TextEncoder();
const graphemeSegmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("en", { granularity: "grapheme" })
  : null;

function utf8ByteLength(str) {
  let ascii = true;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) >= 0x80) {
      ascii = false;
      break;
    }
  }
  return ascii ? str.length : utf8Encoder.encode(str).length;
}

// Escape RFC 5545 §3.3.11 TEXT values and strip disallowed control characters.
export function escapeIcsText(value) {
  return String(value ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u2028\u2029]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

// Fast-path RFC 5545 §3.1 75-octet folding without splitting grapheme clusters or allocating per ASCII char.
export function foldIcsLine(line) {
  const str = String(line ?? "");
  if (utf8ByteLength(str) <= 75) return str;

  const chunks = [];
  let current = "";
  let currentBytes = 0;

  const iter = graphemeSegmenter ? graphemeSegmenter.segment(str) : null;
  const pushSegment = (segment) => {
    const segBytes = segment.length === 1 && segment.charCodeAt(0) < 0x80
      ? 1
      : utf8Encoder.encode(segment).length;
    if (currentBytes + segBytes > 75 && current.length > 0) {
      chunks.push(current);
      current = " " + segment;
      currentBytes = 1 + segBytes;
    } else {
      current += segment;
      currentBytes += segBytes;
    }
  };

  if (iter) {
    for (const { segment } of iter) pushSegment(segment);
  } else {
    for (const segment of str) pushSegment(segment);
  }

  if (current.length > 0) chunks.push(current);
  return chunks.join("\r\n");
}

export function serializeIcs(lines) {
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

// Monotonic quantized SEQUENCE (15-min epochs since 2020-01-01) so Apple, Google, and Outlook
// always apply updates to moving "Now" or shifting forecast events while preserving ETag stability.
function sequenceForDate(nowDate, bucketSec = 900) {
  const epochBase = 1577836800; // 2020-01-01T00:00:00Z
  const sec = Math.floor(nowDate.getTime() / 1000);
  return Math.max(0, Math.floor((sec - epochBase) / bucketSec));
}

export function buildWeatherIcs(model, address, nowDate = new Date()) {
  const dtstamp = calDateUTC(nowDate);
  const seq = sequenceForDate(nowDate, 900);
  const tz = sanitizeTimeZone(model.timezone, "UTC");
  const escapedLocation = escapeIcsText(address);
  const calName = escapeIcsText(`Sunblock (${address})`);
  const dataCredit = model.source === "noaa-nws" ? "NOAA/NWS (Public Domain)" : "Open-Meteo (CC BY 4.0)";

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Sunblock//0.6a//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `NAME:${calName}`,
    `X-WR-CALNAME:${calName}`,
    `X-WR-CALDESC:${escapeIcsText(`Daily weather briefings by Sunblock (sunblock.app). Weather data by ${dataCredit}. Informational only; not for life-safety use.`)}`,
    `X-WR-TIMEZONE:${tz}`,
    "COLOR:seagreen",
    "X-APPLE-CALENDAR-COLOR:#2d6a4f",
    "X-PUBLISHED-TTL:PT1H",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H"
  ];

  for (const ev of model.events) {
    if (!ev.allDay && !ev.utcStart) continue;
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${ev.uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(`LAST-MODIFIED:${dtstamp}`);
    lines.push(`SEQUENCE:${seq}`);
    if (ev.allDay && ev.dateStart && ev.dateEnd) {
      lines.push(`DTSTART;VALUE=DATE:${ev.dateStart}`);
      lines.push(`DTEND;VALUE=DATE:${ev.dateEnd}`);
    } else {
      lines.push(`DTSTART:${ev.utcStart}`);
      if (ev.utcEnd) {
        lines.push(`DTEND:${ev.utcEnd}`);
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
    lines.push("X-MICROSOFT-CDO-BUSYSTATUS:FREE");
    lines.push("STATUS:CONFIRMED");
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return serializeIcs(lines);
}

export function buildTideIcs(model, nowDate = new Date()) {
  const dtstamp = calDateUTC(nowDate);
  const seq = sequenceForDate(nowDate, 900);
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
    "COLOR:steelblue",
    "X-APPLE-CALENDAR-COLOR:#0071a4",
    "X-PUBLISHED-TTL:PT6H",
    "REFRESH-INTERVAL;VALUE=DURATION:PT6H"
  ];

  for (const ev of model.events) {
    if (!ev.allDay && !ev.utcStart) continue;
    lines.push("BEGIN:VEVENT", `UID:${ev.uid}`, `DTSTAMP:${dtstamp}`, `LAST-MODIFIED:${dtstamp}`, `SEQUENCE:${seq}`);
    if (ev.allDay && ev.dateStart && ev.dateEnd) {
      lines.push(`DTSTART;VALUE=DATE:${ev.dateStart}`, `DTEND;VALUE=DATE:${ev.dateEnd}`);
    } else {
      lines.push(`DTSTART:${ev.utcStart}`);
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
      "X-MICROSOFT-CDO-BUSYSTATUS:FREE",
      "STATUS:CONFIRMED",
      "END:VEVENT"
    );
  }

  lines.push("END:VCALENDAR");
  return serializeIcs(lines);
}

// NOAA solar equations (±1 min accuracy worldwide) so NWS fallback days always have accurate sunrise/sunset.
export function computeSolarTimes(lat, lon, dateIso, timeZone) {
  const m = String(dateIso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || !Number.isFinite(lat) || !Number.isFinite(lon)) return { sunrise: "", sunset: "" };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;

  const dayOfYear = Math.floor((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 0)) / 86400000);
  const gamma = (2 * Math.PI / 365) * (dayOfYear - 1);
  const eqTime = 229.18 * (
    0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) -
    0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma)
  );
  const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);

  const cosHa = (Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl))) -
    Math.tan(lat * rad) * Math.tan(decl);
  if (cosHa > 1 || cosHa < -1) return { sunrise: "", sunset: "" }; // Polar night or midnight sun

  const haDeg = Math.acos(cosHa) * deg;
  const sunriseUtcMin = 720 - 4 * (lon + haDeg) - eqTime;
  const sunsetUtcMin = 720 - 4 * (lon - haDeg) - eqTime;
  const dayStartUtcMs = Date.UTC(year, month - 1, day);
  return {
    sunrise: formatNowInTimezone(timeZone, new Date(dayStartUtcMs + Math.round(sunriseUtcMin) * 60000)),
    sunset: formatNowInTimezone(timeZone, new Date(dayStartUtcMs + Math.round(sunsetUtcMin) * 60000))
  };
}

const COMPASS_DEGREES = {
  N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
  S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5
};

function nwsShortForecastToWmo(text, prob = 100) {
  const s = String(text || "").toLowerCase();
  const pop = Number.isFinite(prob) ? prob : 100;
  if (pop >= 15 && /thunder|t-storm|tstm/.test(s)) return 95;
  if (pop >= 25) {
    if (/freezing rain|sleet|ice pellets|wintry mix/.test(s)) return 66;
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
  }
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
// with exact UTC timestamps and astronomical sunrise/sunset (no fabricated QPF amounts).
export function normalizeNwsHourlyForecast(periods, timeZone = "America/New_York", lat = NaN, lon = NaN, nowDate = new Date()) {
  const list = Array.isArray(periods) ? periods.filter((p) => p && typeof p.startTime === "string") : [];
  const tz = sanitizeTimeZone(timeZone, "America/New_York");

  const times = [];
  const utcMsArr = [];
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
    const parsedMs = Date.parse(p.startTime);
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
    const code = nwsShortForecastToWmo(p.shortForecast, prob);
    const dayFlag = p.isDaytime ? 1 : 0;
    const dirDeg = COMPASS_DEGREES[String(p.windDirection || "").trim().toUpperCase()] ?? NaN;

    times.push(localIso);
    utcMsArr.push(parsedMs);
    temps.push(tempC);
    appTemps.push(appC);
    pProbs.push(prob);
    pAmts.push(0);
    isDays.push(dayFlag);
    uvs.push(0);
    codes.push(code);
    winds.push(windKmh);
    gusts.push(windKmh);
    dirs.push(dirDeg);

    const dKey = localIso.slice(0, 10);
    let dEntry = dailyMap.get(dKey);
    if (!dEntry) {
      dEntry = { precipProbMax: 0 };
      dailyMap.set(dKey, dEntry);
    }
    if (prob > dEntry.precipProbMax) dEntry.precipProbMax = prob;
  }

  const dailyTime = Array.from(dailyMap.keys());
  const solarByDay = dailyTime.map((dKey) => computeSolarTimes(lat, lon, dKey, tz));
  const nowMs = nowDate.getTime();
  let curIdx = 0;
  for (let i = 0; i < utcMsArr.length; i++) {
    if (Number.isFinite(utcMsArr[i]) && utcMsArr[i] <= nowMs && nowMs < utcMsArr[i] + 3600000) {
      curIdx = i;
      break;
    }
  }
  const current = times.length > 0
    ? {
        time: times[curIdx],
        utc_ms: utcMsArr[curIdx],
        temperature_2m: temps[curIdx],
        apparent_temperature: appTemps[curIdx],
        is_day: isDays[curIdx],
        weather_code: codes[curIdx],
        wind_speed_10m: winds[curIdx],
        wind_gusts_10m: gusts[curIdx]
      }
    : undefined;

  return {
    timezone: tz,
    source: "noaa-nws",
    hasQpf: false,
    current_units: { temperature_2m: "°C", apparent_temperature: "°C", wind_speed_10m: "km/h", wind_gusts_10m: "km/h" },
    hourly_units: { temperature_2m: "°C", apparent_temperature: "°C", wind_speed_10m: "km/h", wind_gusts_10m: "km/h", precipitation: "mm" },
    daily_units: { precipitation_sum: "mm" },
    current,
    hourly: {
      time: times,
      utc_ms: utcMsArr,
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
      sunrise: solarByDay.map((s) => s.sunrise),
      sunset: solarByDay.map((s) => s.sunset),
      precipitation_sum: dailyTime.map(() => 0),
      precipitation_probability_max: dailyTime.map((k) => dailyMap.get(k).precipProbMax)
    }
  };
}
