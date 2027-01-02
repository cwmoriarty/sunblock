// Worker-only RFC 5545 iCalendar serializer, NOAA astronomical solar calculator,
// and commercial-safe weather/AQI normalizers (NOAA/NWS, MET Norway, WeatherAPI, OpenWeatherMap, AirNow, OpenAQ).
// Not shipped to browsers.

import {
  calDateUTC,
  formatNowInTimezone,
  sanitizeTimeZone,
  weatherSourceCredit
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
  const dataCredit = weatherSourceCredit(model.source);

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Sunblock//0.8//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `NAME:${calName}`,
    `X-WR-CALNAME:${calName}`,
    `X-WR-CALDESC:${escapeIcsText(`Daily weather briefings by Sunblock (sunblock.app). Weather: ${dataCredit}. Informational only; not for life-safety use.`)}`,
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
    "PRODID:-//Sunblock Tides//0.8//EN",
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

// NOAA solar equations (±1 min accuracy worldwide), also returning polar night / 24h daylight state.
export function computeSolarTimes(lat, lon, dateIso, timeZone) {
  const m = String(dateIso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m || !Number.isFinite(lat) || !Number.isFinite(lon)) return { sunrise: "", sunset: "", polar: "" };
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
  if (cosHa > 1) return { sunrise: "", sunset: "", polar: "night" };
  if (cosHa < -1) return { sunrise: "", sunset: "", polar: "day" };

  const haDeg = Math.acos(cosHa) * deg;
  const sunriseUtcMin = 720 - 4 * (lon + haDeg) - eqTime;
  const sunsetUtcMin = 720 - 4 * (lon - haDeg) - eqTime;
  const dayStartUtcMs = Date.UTC(year, month - 1, day);
  return {
    sunrise: formatNowInTimezone(timeZone, new Date(dayStartUtcMs + Math.round(sunriseUtcMin) * 60000)),
    sunset: formatNowInTimezone(timeZone, new Date(dayStartUtcMs + Math.round(sunsetUtcMin) * 60000)),
    polar: ""
  };
}

// Solar altitude sine at a UTC instant, using the NOAA solar equations (±1 min accuracy worldwide).
function solarAltitudeSin(lat, lon, utcMs) {
  const d = new Date(utcMs);
  const rad = Math.PI / 180;
  const year = d.getUTCFullYear();
  const dayOfYear = Math.floor((Date.UTC(year, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(year, 0, 0)) / 86400000);
  const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60;
  const gamma = (2 * Math.PI / 365) * (dayOfYear - 1 + (utcHours - 12) / 24);
  const eqTime = 229.18 * (
    0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) -
    0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma)
  );
  const decl = 0.006918 - 0.399912 * Math.cos(gamma) + 0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) + 0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) + 0.00148 * Math.sin(3 * gamma);
  const trueSolarMin = (((utcHours * 60 + eqTime + 4 * lon) % 1440) + 1440) % 1440;
  const haRad = ((trueSolarMin / 4) - 180) * rad;
  return Math.sin(lat * rad) * Math.sin(decl) + Math.cos(lat * rad) * Math.cos(decl) * Math.cos(haRad);
}

// Determine whether the sun is above the horizon (-0.833° refraction) at a given UTC timestamp.
export function isDayAtUtc(lat, lon, utcMs) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(utcMs)) return 1;
  return solarAltitudeSin(lat, lon, utcMs) > Math.sin(-0.833 * Math.PI / 180) ? 1 : 0;
}

// Clear-sky UV index estimate from solar elevation (no cloud or ozone correction), derived from the
// same NOAA solar equations: 12.5 * sinAlt^2.42 rounded to one decimal; 0 when the sun is at or below the horizon.
export function computeUvIndexAtUtc(lat, lon, utcMs) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(utcMs)) return 0;
  const sinAlt = solarAltitudeSin(lat, lon, utcMs);
  if (sinAlt <= 0) return 0;
  return Math.round(12.5 * Math.pow(sinAlt, 2.42) * 10) / 10;
}

function selectCurrentHourIndex(utcMsArr, nowDate) {
  const nowMs = nowDate.getTime();
  for (let i = 0; i < utcMsArr.length; i++) {
    if (Number.isFinite(utcMsArr[i]) && utcMsArr[i] <= nowMs && nowMs < utcMsArr[i] + 3600000) {
      return i;
    }
  }
  let best = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < utcMsArr.length; i++) {
    const diff = Math.abs(nowMs - utcMsArr[i]);
    if (Number.isFinite(diff) && diff < bestDiff && diff <= 3 * 3600000) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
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

// 1. NOAA/NWS hourly forecast normalizer (US Public Domain)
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
    uvs.push(computeUvIndexAtUtc(lat, lon, parsedMs));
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
  const curIdx = selectCurrentHourIndex(utcMsArr, nowDate);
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
    hasPrecipProb: true,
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
      polar: solarByDay.map((s) => s.polar),
      precipitation_sum: dailyTime.map(() => 0),
      precipitation_probability_max: dailyTime.map((k) => dailyMap.get(k).precipProbMax)
    }
  };
}

// 2. MET Norway Locationforecast 2.0 /complete normalizer (Global CC BY 4.0 / NLOD 2.0, commercial-safe)
export function metNoSymbolToWmo(symbolCode) {
  const base = String(symbolCode || "").toLowerCase().replace(/_(day|night|polartwilight)$/, "");
  if (!base) return 2;
  if (base.includes("thunder")) return 95;
  if (base.includes("sleet")) return 66;
  if (base.includes("heavysnowshowers")) return 86;
  if (base.includes("snowshowers")) return 85;
  if (base.includes("heavysnow")) return 75;
  if (base.includes("lightsnow")) return 71;
  if (base.includes("snow")) return 73;
  if (base.includes("heavyrainshowers")) return 82;
  if (base.includes("rainshowers")) return 80;
  if (base.includes("heavyrain")) return 65;
  if (base.includes("lightrain")) return 61;
  if (base.includes("rain")) return 63;
  if (base === "fog") return 45;
  if (base === "cloudy") return 3;
  if (base === "partlycloudy") return 2;
  if (base === "fair") return 1;
  if (base === "clearsky") return 0;
  return 2;
}

export function normalizeMetNoForecast(metData, lat, lon, timeZone = "UTC", nowDate = new Date()) {
  const series = Array.isArray(metData?.properties?.timeseries) ? metData.properties.timeseries : [];
  const tz = sanitizeTimeZone(timeZone, "UTC");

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
  let sawProb = false;

  const pushSample = (utcMs, tempC, appC, prob, pAmt, uvVal, code, windKmh, gustKmh, dirDeg) => {
    const localIso = formatNowInTimezone(tz, new Date(utcMs));
    const dayFlag = isDayAtUtc(lat, lon, utcMs);
    times.push(localIso);
    utcMsArr.push(utcMs);
    temps.push(tempC);
    appTemps.push(appC);
    pProbs.push(prob);
    pAmts.push(pAmt);
    isDays.push(dayFlag);
    uvs.push(dayFlag ? uvVal : 0);
    codes.push(code);
    winds.push(windKmh);
    gusts.push(gustKmh);
    dirs.push(dirDeg);

    const dKey = localIso.slice(0, 10);
    let dEntry = dailyMap.get(dKey);
    if (!dEntry) {
      dEntry = { precipSum: 0, precipProbMax: 0 };
      dailyMap.set(dKey, dEntry);
    }
    if (pAmt > 0) dEntry.precipSum += pAmt;
    if (prob > dEntry.precipProbMax) dEntry.precipProbMax = prob;
  };

  for (let i = 0; i < series.length; i++) {
    const item = series[i];
    const utcMs = Date.parse(item?.time);
    if (!Number.isFinite(utcMs)) continue;
    const inst = item.data?.instant?.details || {};
    const tempC = Number(inst.air_temperature);
    if (!Number.isFinite(tempC)) continue;

    const windMs = Number(inst.wind_speed ?? 0);
    const windKmh = Number.isFinite(windMs) ? windMs * 3.6 : 0;
    const gustMs = Number(inst.wind_speed_of_gust);
    const gustKmh = Number.isFinite(gustMs) ? gustMs * 3.6 : windKmh;
    const dirDeg = Number.isFinite(Number(inst.wind_from_direction)) ? Number(inst.wind_from_direction) : NaN;
    const rh = Number(inst.relative_humidity);
    const appC = Number.isFinite(Number(inst.apparent_air_temperature))
      ? Number(inst.apparent_air_temperature)
      : estimateApparentTempC(tempC, windKmh, rh);

    const cloudFrac = Math.max(0, Math.min(1, Number(inst.cloud_area_fraction ?? 0) / 100));
    const uvClear = Number(inst.ultraviolet_index_clear_sky ?? 0);
    const uvVal = Number.isFinite(uvClear) && uvClear > 0
      ? Math.max(0, uvClear * (1 - 0.75 * (cloudFrac ** 3.4)))
      : 0;

    const n1 = item.data?.next_1_hours;
    const n6 = item.data?.next_6_hours;
    const n12 = item.data?.next_12_hours;
    const block = n1 || n6 || n12 || {};
    const details = block.details || {};
    const sym = block.summary?.symbol_code || "";
    const code = metNoSymbolToWmo(sym);

    const rawProb = details.probability_of_precipitation;
    const hasRowProb = rawProb !== null && rawProb !== undefined && Number.isFinite(Number(rawProb));
    if (hasRowProb) sawProb = true;
    const prob = hasRowProb ? Math.max(0, Math.min(100, Number(rawProb))) : 0;
    const pAmt = Number.isFinite(Number(details.precipitation_amount)) ? Math.max(0, Number(details.precipitation_amount)) : 0;

    pushSample(utcMs, tempC, appC, prob, pAmt, uvVal, code, windKmh, gustKmh, dirDeg);

    // For 6-hourly steps (days 3–10), inject midpoint high/low if next_6_hours carries sharper extremes (pAmt = 0 to avoid double-counting)
    if (!n1 && n6?.details) {
      const tMax = Number(n6.details.air_temperature_max);
      const tMin = Number(n6.details.air_temperature_min);
      const midMs = utcMs + 3 * 3600000;
      if (Number.isFinite(tMax) && tMax > tempC + 0.4) {
        pushSample(midMs, tMax, estimateApparentTempC(tMax, windKmh, rh), prob, 0, uvVal, code, windKmh, gustKmh, dirDeg);
      } else if (Number.isFinite(tMin) && tMin < tempC - 0.4) {
        pushSample(midMs, tMin, estimateApparentTempC(tMin, windKmh, rh), prob, 0, uvVal, code, windKmh, gustKmh, dirDeg);
      }
    }
  }

  const dailyTime = Array.from(dailyMap.keys());
  const solarByDay = dailyTime.map((dKey) => computeSolarTimes(lat, lon, dKey, tz));
  const curIdx = selectCurrentHourIndex(utcMsArr, nowDate);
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
    source: "met-no",
    hasQpf: true,
    hasPrecipProb: sawProb,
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
      polar: solarByDay.map((s) => s.polar),
      precipitation_sum: dailyTime.map((k) => Number(dailyMap.get(k).precipSum.toFixed(2))),
      precipitation_probability_max: dailyTime.map((k) => dailyMap.get(k).precipProbMax)
    }
  };
}

// 3. WeatherAPI.com backup normalizer (Free commercial tier: 1M calls/mo, 3-day hourly + UV + AQI)
function weatherApiCodeToWmo(code) {
  const c = Number(code);
  if (c === 1000) return 0;
  if (c === 1003) return 2;
  if (c === 1006 || c === 1009) return 3;
  if (c === 1030 || c === 1135 || c === 1147) return 45;
  if ([1087, 1273, 1276, 1279, 1282].includes(c)) return 95;
  if ([1069, 1072, 1168, 1171, 1198, 1201, 1204, 1207, 1237, 1249, 1252, 1261, 1264].includes(c)) return 66;
  if ([1114, 1117, 1222, 1225].includes(c)) return 75;
  if ([1066, 1210, 1213, 1255].includes(c)) return 71;
  if ([1216, 1219, 1258].includes(c)) return 73;
  if ([1150, 1153].includes(c)) return 51;
  if ([1063, 1180, 1183, 1240].includes(c)) return 61;
  if ([1186, 1189, 1243].includes(c)) return 63;
  if ([1192, 1195, 1246].includes(c)) return 65;
  return 2;
}

export function normalizeWeatherApiForecast(data, lat, lon, nowDate = new Date()) {
  const tz = sanitizeTimeZone(data?.location?.tz_id, "UTC");
  const days = Array.isArray(data?.forecast?.forecastday) ? data.forecast.forecastday : [];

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

  const dailyTime = [];
  const dailyPrecipSum = [];
  const dailyPrecipProb = [];

  for (const day of days) {
    if (!day?.date) continue;
    dailyTime.push(day.date);
    dailyPrecipSum.push(Number(day.day?.totalprecip_mm ?? 0) || 0);
    dailyPrecipProb.push(Math.max(Number(day.day?.daily_chance_of_rain ?? 0) || 0, Number(day.day?.daily_chance_of_snow ?? 0) || 0));

    for (const h of day.hour || []) {
      const utcMs = Number(h.time_epoch) * 1000;
      const localIso = String(h.time || "").replace(" ", "T");
      if (!Number.isFinite(utcMs) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(localIso)) continue;
      times.push(localIso);
      utcMsArr.push(utcMs);
      temps.push(Number(h.temp_c));
      appTemps.push(Number.isFinite(Number(h.feelslike_c)) ? Number(h.feelslike_c) : Number(h.temp_c));
      pProbs.push(Math.max(Number(h.chance_of_rain ?? 0) || 0, Number(h.chance_of_snow ?? 0) || 0));
      pAmts.push(Math.max(0, Number(h.precip_mm ?? 0) || 0));
      isDays.push(h.is_day ? 1 : 0);
      uvs.push(Math.max(0, Number(h.uv ?? 0) || 0));
      codes.push(weatherApiCodeToWmo(h.condition?.code));
      winds.push(Math.max(0, Number(h.wind_kph ?? 0) || 0));
      gusts.push(Math.max(0, Number(h.gust_kph ?? h.wind_kph ?? 0) || 0));
      dirs.push(Number.isFinite(Number(h.wind_degree)) ? Number(h.wind_degree) : NaN);
    }
  }

  const solarByDay = dailyTime.map((dKey) => computeSolarTimes(lat, lon, dKey, tz));
  const curIdx = selectCurrentHourIndex(utcMsArr, nowDate);
  const cur = data?.current;
  const current = cur && Number.isFinite(Number(cur.temp_c))
    ? {
        time: formatNowInTimezone(tz, Number.isFinite(Number(cur.last_updated_epoch)) ? new Date(Number(cur.last_updated_epoch) * 1000) : nowDate),
        utc_ms: Number.isFinite(Number(cur.last_updated_epoch)) ? Number(cur.last_updated_epoch) * 1000 : nowDate.getTime(),
        temperature_2m: Number(cur.temp_c),
        apparent_temperature: Number.isFinite(Number(cur.feelslike_c)) ? Number(cur.feelslike_c) : Number(cur.temp_c),
        is_day: cur.is_day ? 1 : 0,
        weather_code: weatherApiCodeToWmo(cur.condition?.code),
        wind_speed_10m: Math.max(0, Number(cur.wind_kph ?? 0) || 0),
        wind_gusts_10m: Math.max(0, Number(cur.gust_kph ?? cur.wind_kph ?? 0) || 0)
      }
    : (times.length > 0 ? {
        time: times[curIdx],
        utc_ms: utcMsArr[curIdx],
        temperature_2m: temps[curIdx],
        apparent_temperature: appTemps[curIdx],
        is_day: isDays[curIdx],
        weather_code: codes[curIdx],
        wind_speed_10m: winds[curIdx],
        wind_gusts_10m: gusts[curIdx]
      } : undefined);

  return {
    timezone: tz,
    source: "weatherapi",
    hasQpf: true,
    hasPrecipProb: true,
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
      polar: solarByDay.map((s) => s.polar),
      precipitation_sum: dailyPrecipSum,
      precipitation_probability_max: dailyPrecipProb
    }
  };
}

// 4. OpenWeatherMap 5-day/3-hour backup normalizer (Free commercial tier: 1,000 calls/day)
function owmIdToWmo(id) {
  const n = Number(id);
  if (n >= 200 && n < 300) return 95;
  if (n >= 300 && n < 400) return 51;
  if (n === 511 || (n >= 611 && n <= 616)) return 66;
  if (n === 500 || n === 520) return 61;
  if (n === 501 || n === 521) return 63;
  if (n >= 502 && n < 600) return 65;
  if (n === 600 || n === 620) return 71;
  if (n === 601 || n === 621) return 73;
  if (n >= 602 && n < 700) return 75;
  if (n >= 700 && n < 800) return 45;
  if (n === 800) return 0;
  if (n === 801) return 1;
  if (n === 802) return 2;
  if (n >= 803) return 3;
  return 2;
}

export function normalizeOpenWeatherForecast(data, lat, lon, timeZone = "UTC", nowDate = new Date()) {
  const list = Array.isArray(data?.list) ? data.list : [];
  const tz = sanitizeTimeZone(timeZone, "UTC");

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

  for (const item of list) {
    const utcMs = Number(item?.dt) * 1000;
    const tempC = Number(item?.main?.temp);
    if (!Number.isFinite(utcMs) || !Number.isFinite(tempC)) continue;
    const localIso = formatNowInTimezone(tz, new Date(utcMs));
    const appC = Number.isFinite(Number(item.main.feels_like)) ? Number(item.main.feels_like) : tempC;
    const prob = Math.round(Math.max(0, Math.min(1, Number(item.pop ?? 0) || 0)) * 100);
    const pAmt = Math.max(0, (Number(item.rain?.["3h"] ?? 0) || 0) + (Number(item.snow?.["3h"] ?? 0) || 0));
    const windKmh = Math.max(0, (Number(item.wind?.speed ?? 0) || 0) * 3.6);
    const gustKmh = Math.max(windKmh, (Number(item.wind?.gust ?? 0) || 0) * 3.6);
    const dirDeg = Number.isFinite(Number(item.wind?.deg)) ? Number(item.wind.deg) : NaN;
    const code = owmIdToWmo(item.weather?.[0]?.id);
    const dayFlag = isDayAtUtc(lat, lon, utcMs);

    times.push(localIso);
    utcMsArr.push(utcMs);
    temps.push(tempC);
    appTemps.push(appC);
    pProbs.push(prob);
    pAmts.push(pAmt);
    isDays.push(dayFlag);
    uvs.push(0);
    codes.push(code);
    winds.push(windKmh);
    gusts.push(gustKmh);
    dirs.push(dirDeg);

    const dKey = localIso.slice(0, 10);
    let dEntry = dailyMap.get(dKey);
    if (!dEntry) {
      dEntry = { precipSum: 0, precipProbMax: 0 };
      dailyMap.set(dKey, dEntry);
    }
    dEntry.precipSum += pAmt;
    if (prob > dEntry.precipProbMax) dEntry.precipProbMax = prob;
  }

  const dailyTime = Array.from(dailyMap.keys());
  const solarByDay = dailyTime.map((dKey) => computeSolarTimes(lat, lon, dKey, tz));
  const curIdx = selectCurrentHourIndex(utcMsArr, nowDate);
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
    source: "openweathermap",
    hasQpf: true,
    hasPrecipProb: true,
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
      polar: solarByDay.map((s) => s.polar),
      precipitation_sum: dailyTime.map((k) => Number(dailyMap.get(k).precipSum.toFixed(2))),
      precipitation_probability_max: dailyTime.map((k) => dailyMap.get(k).precipProbMax)
    }
  };
}

// Official 2024 US EPA PM2.5 (µg/m³) -> US AQI linear breakpoint conversion.
export function pm25ToUsAqi(pm25) {
  const c = Math.floor(Number(pm25) * 10) / 10;
  if (!Number.isFinite(c) || c < 0) return null;
  const bp = [
    [0.0, 9.0, 0, 50],
    [9.1, 35.4, 51, 100],
    [35.5, 55.4, 101, 150],
    [55.5, 125.4, 151, 200],
    [125.5, 225.4, 201, 300],
    [225.5, 500.4, 301, 500]
  ];
  for (const [cLo, cHi, iLo, iHi] of bp) {
    if (c <= cHi) {
      return Math.round(((iHi - iLo) / (cHi - cLo)) * (c - cLo) + iLo);
    }
  }
  return 500;
}

// Map daily EPA AirNow forecast rows into hourly AQI points matching forecast timestamps (noon peak).
export function normalizeAirNowForecast(rows, forecastTimes = []) {
  const list = Array.isArray(rows) ? rows : [];
  const byDate = new Map();
  for (const r of list) {
    const dk = String(r?.DateForecast || r?.DateObserved || "").trim().slice(0, 10);
    const aqi = Number(r?.AQI);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dk) || !Number.isFinite(aqi) || aqi < 0) continue;
    if (!byDate.has(dk) || aqi > byDate.get(dk)) byDate.set(dk, aqi);
  }
  if (byDate.size === 0) return null;
  const time = [];
  const us_aqi = [];
  const pm2_5 = [];
  for (const t of forecastTimes) {
    const dk = String(t).slice(0, 10);
    if (byDate.has(dk)) {
      time.push(t);
      us_aqi.push(byDate.get(dk));
      pm2_5.push(null);
    }
  }
  if (time.length === 0) {
    for (const [dk, aqi] of byDate.entries()) {
      time.push(`${dk}T12:00`);
      us_aqi.push(aqi);
      pm2_5.push(null);
    }
  }
  return { source: "airnow", hourly: { time, us_aqi, pm2_5 } };
}
