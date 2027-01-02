import test from "node:test";
import assert from "node:assert/strict";

import {
  buildTideModel,
  buildWeatherModel,
  calDateStr,
  calDateUTC,
  convertMetricForecastToImperial,
  isUsCoordinates,
  isValidTimeZone,
  localIsoToUtc,
  noaaStationToTimeZone,
  parseMinAqi,
  sanitizeTimeZone
} from "../public/sunblock-engine.js";

import {
  buildTideIcs,
  buildWeatherIcs,
  computeSolarTimes,
  escapeIcsText,
  foldIcsLine,
  normalizeNwsHourlyForecast
} from "../server-ics.js";

import {
  buildClientTideModel,
  buildClientWeatherModel,
  buildOutlook365SubscribeUrl,
  buildOutlookSubscribeUrl
} from "../public/sunblock-core.js";

import worker from "../worker.js";

test("calDateUTC, calDateStr, localIsoToUtc, timezone validation, US bounds, and NOAA timezones", () => {
  assert.equal(calDateUTC(new Date("2026-03-08T07:30:05Z")), "20260308T073005Z");
  assert.equal(calDateStr("2026-03-08T15:00"), "20260308T150000");
  assert.equal(calDateStr("2026-11-24 04:01"), "20261124T040100");
  assert.equal(calDateStr("invalid"), "");

  // DST transitions + quarter-hour offset (Kathmandu +05:45)
  assert.equal(localIsoToUtc("2026-03-08T01:00", "America/New_York"), "20260308T060000Z");
  assert.equal(localIsoToUtc("2026-03-08T15:00", "America/New_York"), "20260308T190000Z");
  assert.equal(localIsoToUtc("2026-03-08T15:00", "America/New_York", 3600000), "20260308T200000Z");
  assert.equal(localIsoToUtc("2026-12-27T11:00", "Asia/Kathmandu"), "20261227T051500Z");
  assert.equal(localIsoToUtc("2026-07-01T12:00", "Asia/Tokyo"), "20260701T030000Z");

  assert.equal(isValidTimeZone("America/New_York"), true);
  assert.equal(isValidTimeZone("Fake/Zone"), false);
  assert.equal(sanitizeTimeZone("America/New_York"), "America/New_York");
  assert.equal(sanitizeTimeZone("America/New_York\r\nSUMMARY:bad", "UTC"), "UTC");
  assert.equal(sanitizeTimeZone("Fake/Zone", "UTC"), "UTC");

  // Accurate US NWS bounding sub-boxes (excludes Canada/Mexico/Caribbean, includes Guam/Samoa/Aleutians)
  assert.equal(isUsCoordinates(42.56, -70.88), true);    // Beverly, MA
  assert.equal(isUsCoordinates(25.76, -80.19), true);    // Miami, FL
  assert.equal(isUsCoordinates(13.44, 144.79), true);    // Guam
  assert.equal(isUsCoordinates(-14.27, -170.70), true);  // American Samoa
  assert.equal(isUsCoordinates(51.88, -176.65), true);   // Adak, AK
  assert.equal(isUsCoordinates(45.50, -73.57), false);   // Montreal, QC (Canada)
  assert.equal(isUsCoordinates(19.43, -99.13), false);   // Mexico City
  assert.equal(isUsCoordinates(23.11, -82.36), false);   // Havana, Cuba

  assert.equal(noaaStationToTimeZone("MA", -5), "America/New_York");
  assert.equal(noaaStationToTimeZone("HI", -10), "Pacific/Honolulu");
  assert.equal(noaaStationToTimeZone("AK", -10), "America/Adak");
  assert.equal(noaaStationToTimeZone("AK", -9), "America/Anchorage");
  assert.equal(noaaStationToTimeZone("AZ", -7), "America/Phoenix");
  assert.equal(noaaStationToTimeZone("PR", -4), "America/Puerto_Rico");
  assert.equal(noaaStationToTimeZone("GU", 10), "Pacific/Guam");
  assert.equal(noaaStationToTimeZone("AS", -11), "Pacific/Pago_Pago");
  assert.equal(noaaStationToTimeZone("CA", null), "America/Los_Angeles");
});

test("escapeIcsText, foldIcsLine, computeSolarTimes, and Outlook subscribe helpers", () => {
  assert.equal(escapeIcsText("Beverly, MA; rain\\snow\nline2\x00\x07"), "Beverly\\, MA\\; rain\\\\snow\\nline2");

  const longEmojiLine = `SUMMARY:${"☀️ ".repeat(40)}Beverly, MA`;
  const folded = foldIcsLine(longEmojiLine);
  const parts = folded.split("\r\n");
  assert.ok(parts.length > 1);
  for (const p of parts) {
    assert.ok(Buffer.byteLength(p, "utf8") <= 75, `Line exceeded 75 octets: ${Buffer.byteLength(p, "utf8")}`);
  }
  assert.equal(folded.replace(/\r\n /g, ""), longEmojiLine);

  const solarBoston = computeSolarTimes(42.36, -71.06, "2026-06-21", "America/New_York");
  assert.match(solarBoston.sunrise, /^2026-06-21T05:0[0-9]|05:1[0-5]$/);
  assert.match(solarBoston.sunset, /^2026-06-21T20:2[0-9]$/);
  const solarPolar = computeSolarTimes(69.65, 18.96, "2026-12-21", "Europe/Oslo");
  assert.equal(solarPolar.sunrise, "");
  assert.equal(solarPolar.sunset, "");

  assert.ok(buildOutlookSubscribeUrl("https://sunblock.app/cal/", "Sunblock").startsWith("https://outlook.live.com/calendar/0/addfromweb?"));
  assert.ok(buildOutlook365SubscribeUrl("https://sunblock.app/cal/", "Sunblock").startsWith("https://outlook.office.com/calendar/0/addfromweb?"));
});

test("buildWeatherModel handles DST spring/fall, UV, precip, alerts, null/stale current, and RFC 5545 output", () => {
  const times = [];
  const temps = [];
  const appTemps = [];
  const isDay = [];
  const uv = [];
  const codes = [];
  const pProb = [];
  const pAmt = [];
  const wind = [];
  const gusts = [];
  const dirs = [];

  for (let h = 0; h < 24; h++) {
    if (h === 2) continue; // DST spring-forward skipped hour
    times.push(`2026-03-08T${String(h).padStart(2, "0")}:00`);
    isDay.push(h >= 7 && h <= 17 ? 1 : 0);
    temps.push(h === 15 ? 78 : h === 7 ? 62 : 68);
    appTemps.push(h === 15 ? 79 : h === 7 ? 60 : 68);
    uv.push(h === 12 ? 10 : h === 15 ? 4 : 0);
    codes.push(h === 19 ? 95 : 0);
    pProb.push(h === 19 ? 80 : 0);
    pAmt.push(h === 19 ? 0.35 : 0);
    wind.push(h === 14 ? 26 : 8);
    gusts.push(h === 14 ? 38 : 12);
    dirs.push(225);
  }
  for (let h = 0; h < 24; h++) {
    times.push(`2026-03-09T${String(h).padStart(2, "0")}:00`);
    isDay.push(h >= 7 && h <= 17 ? 1 : 0);
    temps.push(65);
    appTemps.push(65);
    uv.push(2);
    codes.push(3);
    pProb.push(0);
    pAmt.push(0);
    wind.push(5);
    gusts.push(8);
    dirs.push(90);
  }

  const mockData = {
    timezone: "America/New_York",
    current_units: { temperature_2m: "°F", wind_speed_10m: "mp/h" },
    hourly_units: { temperature_2m: "°F", wind_speed_10m: "mp/h", precipitation: "in" },
    current: { time: "2026-03-08T11:00", temperature_2m: 70, apparent_temperature: 70, is_day: 1, weather_code: 0, wind_speed_10m: 8 },
    hourly: {
      time: times,
      temperature_2m: temps,
      apparent_temperature: appTemps,
      is_day: isDay,
      uv_index: uv,
      weather_code: codes,
      precipitation_probability: pProb,
      precipitation: pAmt,
      wind_speed_10m: wind,
      wind_gusts_10m: gusts,
      wind_direction_10m: dirs
    },
    daily: {
      time: ["2026-03-08", "2026-03-09"],
      sunrise: ["2026-03-08T07:05", "2026-03-09T07:03"],
      sunset: ["2026-03-08T17:45", "2026-03-09T17:46"],
      precipitation_sum: [0.35, 0],
      precipitation_probability_max: [80, 0]
    }
  };

  const nowRef = new Date("2026-03-08T15:30:00Z"); // 11:30 AM EDT (fresh within 2h)
  const model = buildWeatherModel(mockData, {
    latitude: 42.56,
    longitude: -70.88,
    address: "Beverly, MA",
    minUV: 3,
    includeNow: true,
    includePrecip: true,
    includeWind: true,
    includeSun: true,
    nowDate: nowRef
  });

  assert.equal(model.windUnit, "mph");
  const day0Warm = model.events.find((e) => e.uid.includes("20260308-warm"));
  const day0Cold = model.events.find((e) => e.uid.includes("20260308-cold"));
  const day0Precip = model.events.find((e) => e.uid.includes("20260308-precip"));
  const day0Wind = model.events.find((e) => e.uid.includes("20260308-wind"));
  const day0Sun = model.events.find((e) => e.uid.includes("20260308-sunset"));

  assert.equal(day0Warm.temp, 78);
  assert.match(day0Warm.summary, /UV 10/);
  assert.equal(day0Warm.utcStart, "20260308T190000Z");
  assert.equal(day0Warm.utcEnd, "20260308T200000Z");
  assert.equal(day0Cold.temp, 62);
  assert.equal(day0Precip.precipProb, 80);
  assert.equal(day0Wind.wind, 26);
  assert.equal(day0Sun.start, "20260308T174500");

  // Uniform temp day omits duplicate cold event
  assert.equal(model.events.filter((e) => e.uid.includes("20260309") && e.kind === "cold").length, 0);

  const ics = buildWeatherIcs(model, "Beverly, MA", nowRef);
  assert.ok(ics.includes("COLOR:seagreen\r\n"));
  assert.ok(ics.includes("X-APPLE-CALENDAR-COLOR:#2d6a4f\r\n"));
  assert.ok(ics.includes("TRANSP:TRANSPARENT\r\n"));
  assert.ok(ics.includes("X-MICROSOFT-CDO-BUSYSTATUS:FREE\r\n"));
  assert.ok(ics.includes("LAST-MODIFIED:20260308T153000Z\r\n"));
  assert.ok(/\r\nSEQUENCE:\d+\r\n/.test(ics));
  assert.ok(ics.includes("DTSTART:20260308T190000Z\r\n"));
  assert.ok(ics.includes("DTEND:20260308T200000Z\r\n"));
  assert.ok(!ics.includes("DTSTART;TZID="));
  assert.ok(!/\r\nDURATION:/.test(ics));

  // Null current temperature and stale current (>2h old) both suppress bogus "Now" card
  const nullCurrent = buildWeatherModel({
    ...mockData,
    current: { time: "2026-03-08T11:00", temperature_2m: null, apparent_temperature: null, is_day: 1, weather_code: 0 }
  }, { latitude: 42.56, longitude: -70.88, nowDate: nowRef });
  assert.equal(nullCurrent.events.find((e) => e.kind === "now"), undefined);

  const staleCurrent = buildWeatherModel(mockData, {
    latitude: 42.56,
    longitude: -70.88,
    nowDate: new Date("2026-03-08T19:00:00Z") // 4 hours after 11:00 EDT
  });
  assert.equal(staleCurrent.events.find((e) => e.kind === "now"), undefined);

  // Nighttime Now moon icon + NWS alert dedup + expired/Cancel/Minor filtering
  const nightAndAlerts = buildWeatherModel({
    ...mockData,
    current: { time: "2026-03-08T23:00", temperature_2m: -0.2, apparent_temperature: -4, is_day: 0, weather_code: 0, wind_speed_10m: 8 }
  }, {
    latitude: 42.56,
    longitude: -70.88,
    address: "Beverly, MA",
    nowDate: new Date("2026-03-09T03:15:00Z"),
    alertsData: {
      features: [
        { properties: { event: "High Wind Watch", status: "Actual", messageType: "Alert", severity: "Severe", onset: "2026-03-08T15:00:00-04:00", ends: "2026-03-09T10:00:00-04:00" } },
        { properties: { event: "High Wind Watch", status: "Actual", messageType: "Update", severity: "Severe", onset: "2026-03-08T15:00:00-04:00", ends: "2026-03-09T10:00:00-04:00" } },
        { properties: { event: "Cancelled Gale", status: "Actual", messageType: "Cancel", severity: "Severe", onset: "2026-03-08T15:00:00-04:00", ends: "2026-03-09T10:00:00-04:00" } },
        { properties: { event: "Expired Storm", status: "Actual", messageType: "Alert", severity: "Severe", onset: "2026-03-08T08:00:00-04:00", ends: "2026-03-08T12:00:00-04:00" } },
        { properties: { event: "Minor Statement", status: "Actual", severity: "Minor", onset: "2026-03-08T15:00:00-04:00", ends: "2026-03-09T10:00:00-04:00" } }
      ]
    }
  });
  assert.equal(nightAndAlerts.events.find((e) => e.kind === "now").summary, "Now 0°F 🌙");
  const alertEvents = nightAndAlerts.events.filter((e) => e.kind === "alert");
  assert.equal(alertEvents.length, 1);
  assert.equal(alertEvents[0].summary, "⚠️ High Wind Watch");

  // DST fall-back repeated hour (2026-11-01 01:00 twice in America/New_York -> 05:00Z then 06:00Z)
  const fallTimes = ["2026-11-01T00:00", "2026-11-01T01:00", "2026-11-01T01:00", "2026-11-01T02:00"];
  const fallModel = buildWeatherModel({
    timezone: "America/New_York",
    hourly_units: { temperature_2m: "°F", wind_speed_10m: "mph", precipitation: "in" },
    hourly: {
      time: fallTimes,
      temperature_2m: [50, 58, 42, 48],
      apparent_temperature: [50, 58, 42, 48],
      is_day: [0, 0, 0, 0],
      uv_index: [0, 0, 0, 0],
      weather_code: [0, 0, 0, 0],
      precipitation_probability: [0, 0, 0, 0],
      precipitation: [0, 0, 0, 0],
      wind_speed_10m: [5, 5, 5, 5],
      wind_gusts_10m: [8, 8, 8, 8],
      wind_direction_10m: [180, 180, 180, 180]
    },
    daily: { time: ["2026-11-01"], sunrise: ["2026-11-01T06:15"], sunset: ["2026-11-01T16:38"], precipitation_sum: [0], precipitation_probability_max: [0] }
  }, { latitude: 42.56, longitude: -70.88, includeNow: false });
  assert.equal(fallModel.events.find((e) => e.kind === "warm").utcStart, "20261101T050000Z");
  assert.equal(fallModel.events.find((e) => e.kind === "cold").utcStart, "20261101T060000Z");
  // Evening/partial non-polar day MUST NOT claim "Polar night"
  assert.doesNotMatch(fallModel.events.find((e) => e.kind === "allday").summary, /Polar night/);

  // Client wrapper excludes allday from timed events while populating dailySummary[].briefing
  const clientModel = buildClientWeatherModel(mockData, {
    latitude: 42.56,
    longitude: -70.88,
    includeAqi: true,
    nowDate: nowRef,
    aqiData: { hourly: { time: ["2026-03-08T13:00"], us_aqi: [135], pm2_5: [49.4] } }
  });
  assert.equal(clientModel.events.filter((e) => e.kind === "allday").length, 0);
  assert.ok(clientModel.dailySummary[0].briefing);
  assert.match(clientModel.dailySummary[0].briefing.description, /Best outdoor window:/);
  assert.equal(clientModel.events.find((e) => e.kind === "aqi").aqi, 135);

  const imp = convertMetricForecastToImperial({
    current: { temperature_2m: 20, apparent_temperature: 20, wind_speed_10m: 16.0934, wind_gusts_10m: 32.1869 },
    hourly: { temperature_2m: [0, 25], apparent_temperature: [0, 25], wind_speed_10m: [10], wind_gusts_10m: [20], precipitation: [25.4] },
    daily: { precipitation_sum: [12.7] }
  });
  assert.equal(Math.round(imp.current.temperature_2m), 68);
  assert.equal(Number(imp.hourly.precipitation[0].toFixed(2)), 1.0);
  assert.equal(parseMinAqi("1"), 101);
});

test("buildWeatherModel handles polar night (Tromso) and midnight sun (McMurdo)", () => {
  const times = Array.from({ length: 24 }, (_, h) => `2026-12-26T${String(h).padStart(2, "0")}:00`);
  const temps = times.map((_, h) => (h === 14 ? 4 : h === 8 ? -1 : 1));
  const zeros = Array(24).fill(0);
  const ones = Array(24).fill(1);

  const polar = buildWeatherModel({
    timezone: "Europe/Oslo",
    current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
    hourly_units: { temperature_2m: "°C", wind_speed_10m: "km/h", precipitation: "mm" },
    hourly: { time: times, temperature_2m: temps, apparent_temperature: temps, is_day: zeros, uv_index: zeros, weather_code: zeros, precipitation_probability: zeros, precipitation: zeros, wind_speed_10m: Array(24).fill(8), wind_gusts_10m: Array(24).fill(12), wind_direction_10m: Array(24).fill(180) },
    daily: { time: ["2026-12-26"], sunrise: ["2026-12-26T00:00"], sunset: ["2026-12-26T00:00"], precipitation_sum: [0], precipitation_probability_max: [0] }
  }, { latitude: 69.65, longitude: 18.96, address: "Tromso", includeNow: false, includeSun: true });

  assert.match(polar.events.find((e) => e.kind === "allday").summary, /🌙 4°\/-1° · Polar night/);
  assert.equal(polar.events.find((e) => e.kind === "warm").summary, "↑ 4°C 🌙");
  assert.equal(polar.events.find((e) => e.kind === "sun"), undefined);

  const midnight = buildWeatherModel({
    timezone: "Antarctica/McMurdo",
    current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
    hourly_units: { temperature_2m: "°C", wind_speed_10m: "km/h", precipitation: "mm" },
    hourly: { time: times, temperature_2m: temps, apparent_temperature: temps, is_day: ones, uv_index: Array(24).fill(2), weather_code: zeros, precipitation_probability: zeros, precipitation: zeros, wind_speed_10m: Array(24).fill(8), wind_gusts_10m: Array(24).fill(12), wind_direction_10m: Array(24).fill(180) },
    daily: { time: ["2026-12-26"], sunrise: ["2026-12-26T00:00"], sunset: ["2026-12-27T00:00"], precipitation_sum: [0], precipitation_probability_max: [0] }
  }, { latitude: -77.85, longitude: 166.67, address: "McMurdo", includeNow: false, includeSun: true });

  assert.match(midnight.events.find((e) => e.kind === "allday").summary, /☀️ 4°\/-1° · 24h daylight/);
  assert.equal(midnight.events.find((e) => e.kind === "sun"), undefined);
});

test("buildTideModel handles unified GMT metric NOAA data, -0.0 clamp, diurnal tides, and RFC 5545 output", () => {
  // Unified GMT metric predictions (converted to America/New_York EST = UTC-5, feet = m * 3.28084)
  const gmtMetricPreds = [
    { t: "2026-11-24 03:10", v: "2.77", type: "H" },
    { t: "2026-11-24 09:01", v: "-0.004", type: "L" },  // -0.004 m -> must not display "-0.0"
    { t: "2026-11-24 15:16", v: "3.289", type: "H" },   // 10.79 ft at 10:16 AM EST
    { t: "2026-11-24 21:42", v: "-0.351", type: "L" },  // -1.15 ft at 4:42 PM EST
    { t: "2026-11-25 14:30", v: "0.42", type: "H" }     // Diurnal single-high day (no low on Nov 25)
  ];

  const fullFt = buildTideModel(gmtMetricPreds, {
    station: "8442417",
    loc: "Beverly Harbor, MA",
    timezone: "America/New_York",
    unitLabel: "ft",
    sourceUnits: "metric",
    isGmt: true,
    includeNow: true,
    mode: "all",
    maxDays: 2,
    nowDate: new Date("2026-11-24T12:00:00Z")
  });

  assert.equal(fullFt.dailySummary.length, 2);
  assert.ok(Math.abs(fullFt.dailySummary[0].maxHigh - 10.79) < 0.02);
  assert.ok(Math.abs(fullFt.dailySummary[0].minLow - (-1.15)) < 0.02);
  // Diurnal day (Nov 25) still gets an all-day event and summary
  assert.ok(Math.abs(fullFt.dailySummary[1].maxHigh - 1.38) < 0.02);
  assert.equal(fullFt.dailySummary[1].minLow, null);
  assert.ok(fullFt.events.find((e) => e.uid.includes("20261125-summary")));
  // -0.0 clamped cleanly to 0.0
  const nearZeroLow = fullFt.events.find((e) => e.kind === "low" && e.utcStart === "20261124T090100Z");
  assert.ok(nearZeroLow.summary.includes("0.0 ft") && !nearZeroLow.summary.includes("-0.0"));

  // Metric mode formats to 2 decimal places
  const clientMetric = buildClientTideModel(gmtMetricPreds, {
    stationId: "8442417",
    stationName: "Beverly Harbor, MA",
    timezone: "America/New_York",
    unitLabel: "m",
    sourceUnits: "metric",
    isGmt: true,
    includeNow: true,
    mode: "all",
    maxDays: 1,
    nowDate: new Date("2026-11-24T12:00:00Z")
  });
  assert.equal(clientMetric.events.filter((e) => e.kind === "allday").length, 0);
  assert.ok(clientMetric.events.find((e) => e.utcStart === "20261124T151600Z").summary.includes("3.29 m"));

  const ics = buildTideIcs(fullFt, new Date("2026-11-24T12:00:00Z"));
  assert.ok(ics.includes("COLOR:steelblue\r\n"));
  assert.ok(ics.includes("X-MICROSOFT-CDO-BUSYSTATUS:FREE\r\n"));
  assert.ok(ics.includes("DTSTART:20261124T151600Z\r\n"));
  assert.ok(ics.includes("DTEND:20261124T154600Z\r\n"));
  assert.ok(!/\r\nDURATION:/.test(ics));
});

test("Cloudflare Worker handles /cal, /tide, /geo, /health, /api/*, strict validation, weak ETag, and security headers", async () => {
  const originalFetch = globalThis.fetch;
  const fetchedUrls = [];
  const ctx = { waitUntil() {} };
  const kvStore = new Map();
  kvStore.set("zip:01", JSON.stringify({ "01915": [42.5704, -70.8677] }));
  const mockKv = {
    async get(key, opt) {
      const val = kvStore.get(key);
      if (val === undefined) return null;
      const type = typeof opt === "string" ? opt : opt?.type;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key, val) {
      kvStore.set(key, val);
    }
  };

  const todayIso = new Date().toISOString().slice(0, 10);
  const nowHour = new Date().getUTCHours();
  const sampleForecast = {
    timezone: "UTC",
    current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
    hourly_units: { temperature_2m: "°C", wind_speed_10m: "km/h", precipitation: "mm" },
    current: { time: `${todayIso}T${String(nowHour).padStart(2, "0")}:00`, temperature_2m: 5, apparent_temperature: 2, is_day: 1, weather_code: 0, wind_speed_10m: 12 },
    hourly: {
      time: Array.from({ length: 24 }, (_, h) => `${todayIso}T${String(h).padStart(2, "0")}:00`),
      temperature_2m: Array.from({ length: 24 }, (_, h) => (h === 14 ? 8 : 2)),
      apparent_temperature: Array(24).fill(2),
      is_day: Array.from({ length: 24 }, (_, h) => (h >= 7 && h <= 16 ? 1 : 0)),
      uv_index: Array(24).fill(3),
      weather_code: Array(24).fill(0),
      precipitation_probability: Array(24).fill(0),
      precipitation: Array(24).fill(0),
      wind_speed_10m: Array(24).fill(10),
      wind_gusts_10m: Array(24).fill(14),
      wind_direction_10m: Array(24).fill(180)
    },
    daily: {
      time: [todayIso],
      sunrise: [`${todayIso}T07:12`],
      sunset: [`${todayIso}T16:17`],
      precipitation_sum: [0],
      precipitation_probability_max: [0]
    }
  };

  globalThis.fetch = async (url) => {
    const u = String(url);
    fetchedUrls.push(u);
    if (u.includes("open-meteo.com/v1/forecast")) {
      return new Response(JSON.stringify(sampleForecast), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("geocoding-api.open-meteo.com/v1/search")) {
      if (u.includes("NowhereXYZ")) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        results: [
          { name: "Portland", admin1: "Oregon", country_code: "US", country: "United States", latitude: 45.52, longitude: -122.68 },
          { name: "Portland", admin1: "Maine", country_code: "US", country: "United States", latitude: 43.66, longitude: -70.25 }
        ]
      }), { status: 200 });
    }
    if (u.includes("api.weather.gov/alerts")) {
      return new Response(JSON.stringify({ features: [] }), { status: 200, headers: { "Content-Type": "application/geo+json" } });
    }
    if (u.includes("stations.json?type=tidepredictions")) {
      const stations = Array.from({ length: 105 }, (_, i) => ({
        id: String(8440000 + i),
        name: `Harbor ${i}`,
        state: "MA",
        lat: 42.5 + i * 0.001,
        lng: -70.8,
        timezonecorr: -5
      }));
      return new Response(JSON.stringify({ stations }), { status: 200 });
    }
    if (u.includes("tidesandcurrents.noaa.gov/mdapi")) {
      if (u.includes("9999999")) return new Response("Not Found", { status: 404 });
      return new Response(JSON.stringify({ stations: [{ name: "Beverly Harbor", state: "MA", timezonecorr: -5 }] }), { status: 200 });
    }
    if (u.includes("tidesandcurrents.noaa.gov/api/prod/datagetter")) {
      if (u.includes("station=9999999")) {
        return new Response(JSON.stringify({ error: { message: "No Predictions data was found" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ predictions: [{ t: `${todayIso} 15:15`, v: "3.11", type: "H" }] }), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  try {
    // 1. /health with & without KV
    const healthOk = await worker.fetch(new Request("https://sunblock.app/health"), { WEATHER_KV: mockKv }, ctx);
    assert.equal(healthOk.status, 200);
    assert.equal((await healthOk.json()).kv, "ok");
    const healthDown = await worker.fetch(new Request("https://sunblock.app/health"), {}, ctx);
    assert.equal(healthDown.status, 503);

    // 2. /geo returns Cloudflare cf edge metadata with private, no-store
    const geoReq = new Request("https://sunblock.app/geo");
    Object.defineProperty(geoReq, "cf", {
      value: { city: "Beverly", region: "Massachusetts", regionCode: "MA", country: "US", latitude: "42.56", longitude: "-70.88", timezone: "America/New_York" }
    });
    const geoRes = await worker.fetch(geoReq, {}, ctx);
    assert.equal(geoRes.status, 200);
    assert.equal(geoRes.headers.get("cache-control"), "private, no-store");
    const geoJson = await geoRes.json();
    assert.equal(geoJson.city, "Beverly");
    assert.equal(geoJson.lat, 42.56);

    // 3. /tides redirects cleanly to /tide.html
    const redir = await worker.fetch(new Request("https://sunblock.app/tides?lat=42.56&lon=-70.88"), {}, ctx);
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get("location"), "https://sunblock.app/tide.html?lat=42.56&lon=-70.88");

    // 4. Strict validation guards (blank coords, single coord, invalid tz, query > 1024 -> 414, unknown address -> 404)
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal", { method: "OPTIONS" }), {}, ctx)).status, 204);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal", { method: "POST" }), {}, ctx)).status, 405);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal?lat=999&lon=0"), {}, ctx)).status, 400);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal?lat=42.56"), {}, ctx)).status, 400);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal?lat=&lon="), {}, ctx)).status, 400);
    assert.equal((await worker.fetch(new Request(`https://sunblock.app/cal?loc=${"a".repeat(1030)}`), {}, ctx)).status, 414);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal?address=NowhereXYZ"), {}, ctx)).status, 404);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/tide?id=bad!id"), {}, ctx)).status, 400);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/tide?id=8442417&tz=Fake/Zone"), {}, ctx)).status, 400);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/tide?id=9999999"), {}, ctx)).status, 404);

    // 5. /api/geocode ("Portland, ME" prioritizes Maine + KV ZIP 01915 + rate limiter 429)
    const meGeo = await worker.fetch(new Request("https://sunblock.app/api/geocode?q=Portland%2C+ME"), { WEATHER_KV: mockKv }, ctx);
    assert.equal(meGeo.status, 200);
    const meResults = (await meGeo.json()).results;
    assert.equal(meResults[0].name, "Portland, ME");

    const zipGeo = await worker.fetch(new Request("https://sunblock.app/api/geocode?q=01915"), { WEATHER_KV: mockKv }, ctx);
    assert.equal((await zipGeo.json()).results[0].lat, 42.5704);

    const rlRes = await worker.fetch(
      new Request("https://sunblock.app/api/geocode?q=Boston"),
      { API_LIMITER: { async limit() { return { success: false }; } } },
      ctx
    );
    assert.equal(rlRes.status, 429);

    // 6. /api/stations.json, /api/preview, /api/tide
    const staRes = await worker.fetch(new Request("https://sunblock.app/api/stations.json"), { WEATHER_KV: mockKv }, ctx);
    assert.equal(staRes.status, 200);
    const staJson = await staRes.json();
    assert.equal(staJson.length, 105);
    assert.equal(staJson[0][0], "8440000");

    const prevRes = await worker.fetch(new Request("https://sunblock.app/api/preview?lat=42.56&lon=-70.88"), { WEATHER_KV: mockKv }, ctx);
    assert.equal(prevRes.status, 200);
    assert.ok(prevRes.headers.get("server-timing"));
    assert.ok((await prevRes.json()).forecast.hourly);

    const tideApiRes = await worker.fetch(new Request("https://sunblock.app/api/tide?id=8442417"), { WEATHER_KV: mockKv }, ctx);
    assert.equal(tideApiRes.status, 200);
    const tideApiJson = await tideApiRes.json();
    assert.equal(tideApiJson.isGmt, true);
    assert.equal(tideApiJson.sourceUnits, "metric");

    // 7. Valid /cal ICS response + weak ETag (including stripped W/) + commercial API key + security headers + everything=0
    const calRes = await worker.fetch(
      new Request("https://sunblock.app/cal?lat=42.56&lon=-70.88&loc=Beverly%2C+MA&days=1&everything=0"),
      { OPEN_METEO_API_KEY: "test-key" },
      ctx
    );
    assert.equal(calRes.status, 200);
    assert.equal(calRes.headers.get("content-type"), "text/calendar; charset=utf-8");
    assert.equal(calRes.headers.get("x-frame-options"), "DENY");
    assert.equal(calRes.headers.get("x-robots-tag"), "noindex");
    assert.ok(calRes.headers.get("strict-transport-security").includes("max-age=31536000"));
    assert.ok(!calRes.headers.get("cache-control").includes("s-maxage"));
    assert.ok(fetchedUrls.some((u) => u.startsWith("https://customer-api.open-meteo.com/") && u.includes("apikey=test-key")));
    const etag = calRes.headers.get("etag");
    assert.ok(etag && etag.startsWith('W/"'));
    const body = await calRes.text();
    assert.ok(body.includes("BEGIN:VCALENDAR\r\n"));
    assert.ok(body.includes("SUMMARY:Now 41°F ☀️"));

    // Client stripping W/ still gets 304 per RFC 9110 weak comparison
    const strippedEtag = etag.replace(/^W\//, "");
    const notMod = await worker.fetch(
      new Request("https://sunblock.app/cal?lat=42.56&lon=-70.88&loc=Beverly%2C+MA&days=1&everything=0", { headers: { "If-None-Match": strippedEtag } }),
      { OPEN_METEO_API_KEY: "test-key" },
      ctx
    );
    assert.equal(notMod.status, 304);

    // 8. Valid /tide ICS response using unified GMT NOAA call
    const tideRes = await worker.fetch(new Request("https://sunblock.app/tide?id=8442417&days=1"), {}, ctx);
    assert.equal(tideRes.status, 200);
    assert.equal(tideRes.headers.get("content-type"), "text/calendar; charset=utf-8");
    assert.ok(fetchedUrls.some((u) => u.includes("time_zone=gmt") && u.includes("units=metric")));
    const tideBody = await tideRes.text();
    assert.ok(tideBody.includes("Sunblock Tides (Beverly Harbor\\, MA)"));

    // 9. Static asset fallback via env.ASSETS with HTML security headers + true 404 for unknown routes
    const assetRes = await worker.fetch(
      new Request("https://sunblock.app/"),
      { ASSETS: { fetch: async () => new Response("<html>ok</html>", { status: 200 }) } },
      ctx
    );
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers.get("x-frame-options"), "DENY");
    assert.ok(assetRes.headers.get("strict-transport-security").includes("max-age=31536000"));
    assert.ok(assetRes.headers.get("content-security-policy").includes("default-src 'self'"));
    assert.equal(await assetRes.text(), "<html>ok</html>");

    const notFound = await worker.fetch(
      new Request("https://sunblock.app/does-not-exist"),
      { ASSETS: { fetch: async () => new Response("Not Found", { status: 404 }) } },
      ctx
    );
    assert.equal(notFound.status, 404);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WEATHER_KV L2 cache, stale-if-error, zero-upstream US ZIP lookup, and automatic US NOAA/NWS fallback", async () => {
  const originalFetch = globalThis.fetch;
  const kvStore = new Map();
  kvStore.set("zip:01", JSON.stringify({ "01915": [42.5704, -70.8677] }));
  const mockKv = {
    async get(key, opt) {
      const val = kvStore.get(key);
      if (val === undefined) return null;
      const type = typeof opt === "string" ? opt : opt?.type;
      return type === "json" ? JSON.parse(val) : val;
    },
    async put(key, val) {
      kvStore.set(key, val);
    }
  };
  const pending = [];
  const ctx = { waitUntil(p) { pending.push(p); } };
  const calls = [];

  const nwsPeriods = Array.from({ length: 24 }, (_, h) => ({
    startTime: `2026-12-29T${String(h).padStart(2, "0")}:00:00-05:00`,
    isDaytime: h >= 7 && h <= 16,
    temperature: h === 14 ? 50 : 36,
    temperatureUnit: "F",
    probabilityOfPrecipitation: { value: h === 15 ? 70 : 10 },
    relativeHumidity: { value: 60 },
    windSpeed: "12 mph",
    windDirection: "NW",
    shortForecast: h === 15 ? "Wintry Mix" : "Sunny"
  }));

  // Verify pure normalizeNwsHourlyForecast (Wintry Mix -> 66, solar times computed, hasQpf: false)
  const norm = normalizeNwsHourlyForecast(nwsPeriods, "America/New_York", 42.57, -70.87);
  assert.equal(norm.timezone, "America/New_York");
  assert.equal(norm.source, "noaa-nws");
  assert.equal(norm.hasQpf, false);
  assert.equal(norm.hourly.time.length, 24);
  assert.equal(Math.round(norm.hourly.temperature_2m[14]), 10);
  assert.equal(norm.hourly.weather_code[15], 66);
  assert.ok(norm.daily.sunrise[0].startsWith("2026-12-29T07:"));

  // 1. Open-Meteo returns 429 -> US ZIP 01915 resolves from KV (no Zippopotam call!) and auto-falls back to NWS
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("open-meteo.com")) return new Response("Rate limited", { status: 429 });
    if (u.includes("api.weather.gov/points/")) {
      return new Response(JSON.stringify({ properties: { timeZone: "America/New_York", forecastHourly: "https://api.weather.gov/gridpoints/BOX/76,111/forecast/hourly" } }), { status: 200 });
    }
    if (u.includes("forecast/hourly")) {
      return new Response(JSON.stringify({ properties: { periods: nwsPeriods } }), { status: 200 });
    }
    if (u.includes("alerts/active")) {
      return new Response(JSON.stringify({ features: [] }), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };

  try {
    const res1 = await worker.fetch(new Request("https://sunblock.app/cal?zip=01915&days=1"), { WEATHER_KV: mockKv }, ctx);
    await Promise.all(pending);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get("x-sunblock-source"), "noaa-nws");
    const body1 = await res1.text();
    assert.ok(body1.includes("BEGIN:VCALENDAR\r\n"));
    assert.ok(body1.includes("↑ 50°F"));
    assert.ok(body1.includes("NOAA/NWS (Public Domain)"));
    assert.ok(!calls.some((u) => u.includes("zippopotam")), "US ZIP must resolve from WEATHER_KV without Zippopotam");
    assert.ok(calls.some((u) => u.includes("forecast/hourly")), "Must fall back to NOAA/NWS when Open-Meteo returns 429");

    // 2. US_WEATHER_PROVIDER=nws uses NWS directly with zero Open-Meteo calls + selects current hour cleanly
    calls.length = 0;
    kvStore.clear();
    kvStore.set("zip:01", JSON.stringify({ "01915": [42.5704, -70.8677] }));
    const resPrimary = await worker.fetch(
      new Request("https://sunblock.app/cal?zip=01915&days=1"),
      { WEATHER_KV: mockKv, US_WEATHER_PROVIDER: "nws" },
      ctx
    );
    await Promise.all(pending);
    assert.equal(resPrimary.status, 200);
    assert.equal(resPrimary.headers.get("x-sunblock-source"), "noaa-nws");
    assert.ok(!calls.some((u) => u.includes("open-meteo.com")), "US_WEATHER_PROVIDER=nws must not call Open-Meteo for US coords");

    // Current-hour matching on cached NWS periods picks matching hour instead of stale periods[0]
    const normNow = normalizeNwsHourlyForecast(nwsPeriods, "America/New_York", 42.57, -70.87, new Date("2026-12-29T19:15:00Z"));
    assert.equal(normNow.current.time, "2026-12-29T14:00");
    assert.equal(Math.round(normNow.current.temperature_2m), 10);

    // 3. Stale KV entry served when BOTH Open-Meteo and NWS fail
    kvStore.clear();
    kvStore.set("c:/v2/om-weather/42.6,-70.9", JSON.stringify({ data: norm, freshUntil: Date.now() - 1000 }));
    globalThis.fetch = async () => new Response("Down", { status: 503 });
    const res2 = await worker.fetch(new Request("https://sunblock.app/cal?lat=42.57&lon=-70.87&loc=Beverly&days=1"), { WEATHER_KV: mockKv }, ctx);
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get("x-sunblock-data-status"), "stale");
    assert.ok((await res2.text()).includes("↑ 50°F"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
