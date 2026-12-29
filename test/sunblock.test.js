import test from "node:test";
import assert from "node:assert/strict";

import {
  buildTideIcs,
  buildTideModel,
  buildWeatherIcs,
  buildWeatherModel,
  calDateStr,
  calDateUTC,
  convertMetricForecastToImperial,
  escapeIcsText,
  foldIcsLine,
  localIsoToUtc,
  noaaStationToTimeZone,
  normalizeNwsHourlyForecast,
  parseMinAqi,
  sanitizeTimeZone
} from "../public/sunblock-engine.js";

import {
  buildClientTideModel,
  buildClientWeatherModel
} from "../public/sunblock-core.js";

import worker from "../worker.js";

test("calDateUTC, calDateStr, localIsoToUtc, sanitizeTimeZone, and noaaStationToTimeZone handle DST and global zones", () => {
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

  assert.equal(sanitizeTimeZone("America/New_York"), "America/New_York");
  assert.equal(sanitizeTimeZone("America/New_York\r\nSUMMARY:bad", "UTC"), "UTC");

  assert.equal(noaaStationToTimeZone("MA", -5), "America/New_York");
  assert.equal(noaaStationToTimeZone("HI", -10), "Pacific/Honolulu");
  assert.equal(noaaStationToTimeZone("AK", -10), "America/Adak");
  assert.equal(noaaStationToTimeZone("AK", -9), "America/Anchorage");
  assert.equal(noaaStationToTimeZone("AZ", -7), "America/Phoenix");
  assert.equal(noaaStationToTimeZone("PR", -4), "America/Puerto_Rico");
});

test("escapeIcsText and foldIcsLine maintain RFC 5545 safety and grapheme cluster integrity", () => {
  assert.equal(escapeIcsText("Beverly, MA; rain\\snow\nline2"), "Beverly\\, MA\\; rain\\\\snow\\nline2");

  const longEmojiLine = `SUMMARY:${"☀️ ".repeat(40)}Beverly, MA`;
  const folded = foldIcsLine(longEmojiLine);
  const parts = folded.split("\r\n");
  assert.ok(parts.length > 1);
  for (const p of parts) {
    assert.ok(Buffer.byteLength(p, "utf8") <= 75, `Line exceeded 75 octets: ${Buffer.byteLength(p, "utf8")}`);
  }
  const unfolded = folded.replace(/\r\n /g, "");
  assert.equal(unfolded, longEmojiLine);
});

test("buildWeatherModel handles DST, solar-noon UV, evening precip, NWS alerts, nighttime moon, flat-temp dedupe, and AQI", () => {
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
    const dayFlag = h >= 7 && h <= 17 ? 1 : 0;
    isDay.push(dayFlag);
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

  const model = buildWeatherModel(mockData, {
    latitude: 42.56,
    longitude: -70.88,
    address: "Beverly, MA",
    minUV: 3,
    includeNow: true,
    includePrecip: true,
    includeWind: true,
    includeSun: true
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

  const ics = buildWeatherIcs(model, "Beverly, MA", new Date("2026-03-08T16:00:00Z"));
  assert.ok(ics.includes("TRANSP:TRANSPARENT\r\n"));
  assert.ok(ics.includes("DTSTART:20260308T190000Z\r\n"));
  assert.ok(ics.includes("DTEND:20260308T200000Z\r\n"));
  assert.ok(!ics.includes("DTSTART;TZID="));
  assert.ok(!/\r\nDURATION:/.test(ics));

  // Nighttime Now moon icon + NWS alert deduplication + Minor filtering
  const nightAndAlerts = buildWeatherModel({
    ...mockData,
    current: { time: "2026-03-08T23:00", temperature_2m: -0.2, apparent_temperature: -4, is_day: 0, weather_code: 0, wind_speed_10m: 8 }
  }, {
    latitude: 42.56,
    longitude: -70.88,
    address: "Beverly, MA",
    alertsData: {
      features: [
        { properties: { event: "High Wind Watch", status: "Actual", severity: "Severe", onset: "2026-03-08T15:00:00-04:00", ends: "2026-03-08T22:00:00-04:00" } },
        { properties: { event: "High Wind Watch", status: "Actual", severity: "Severe", onset: "2026-03-08T15:00:00-04:00", ends: "2026-03-08T22:00:00-04:00" } },
        { properties: { event: "Minor Statement", status: "Actual", severity: "Minor", onset: "2026-03-08T15:00:00-04:00" } }
      ]
    }
  });
  assert.equal(nightAndAlerts.events.find((e) => e.kind === "now").summary, "Now 0°F 🌙");
  const alertEvents = nightAndAlerts.events.filter((e) => e.kind === "alert");
  assert.equal(alertEvents.length, 1);
  assert.equal(alertEvents[0].summary, "⚠️ High Wind Watch");

  // Client wrapper excludes allday from timed events while populating dailySummary[].briefing
  const clientModel = buildClientWeatherModel(mockData, { latitude: 42.56, longitude: -70.88, includeAqi: true, aqiData: { hourly: { time: ["2026-03-08T13:00"], us_aqi: [135], pm2_5: [49.4] } } });
  assert.equal(clientModel.events.filter((e) => e.kind === "allday").length, 0);
  assert.ok(clientModel.dailySummary[0].briefing);
  assert.match(clientModel.dailySummary[0].briefing.description, /Best outdoor window:/);
  assert.equal(clientModel.events.find((e) => e.kind === "aqi").aqi, 135);

  // Metric to imperial conversion & AQI parsing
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

test("buildTideModel, buildClientTideModel, and buildTideIcs share unified logic", () => {
  const preds = [
    { t: "2026-11-23 22:10", v: "9.10", type: "H" },
    { t: "2026-11-24 04:01", v: "0.34", type: "L" },
    { t: "2026-11-24 10:16", v: "10.79", type: "H" },
    { t: "2026-11-24 16:42", v: "-1.15", type: "L" },
    { t: "2026-11-25 04:55", v: "0.50", type: "L" }
  ];

  const full = buildTideModel(preds, {
    station: "8442417",
    loc: "Beverly Harbor, MA",
    timezone: "America/New_York",
    unitLabel: "ft",
    includeNow: true,
    mode: "all",
    maxDays: 1,
    nowDate: new Date("2026-11-24T12:00:00Z")
  });

  assert.equal(full.events.length, 5);
  assert.equal(full.dailySummary.length, 1);
  assert.equal(full.dailySummary[0].maxHigh, 10.79);
  assert.equal(full.dailySummary[0].minLow, -1.15);
  assert.ok(full.dailySummary[0].briefing);

  const client = buildClientTideModel(preds, {
    stationId: "8442417",
    stationName: "Beverly Harbor, MA",
    timezone: "America/New_York",
    unitLabel: "ft",
    includeNow: true,
    mode: "all",
    maxDays: 1,
    nowDate: new Date("2026-11-24T12:00:00Z")
  });
  assert.equal(client.events.filter((e) => e.kind === "allday").length, 0);
  assert.ok(client.dailySummary[0].briefing);

  const ics = buildTideIcs(full, new Date("2026-11-24T12:00:00Z"));
  assert.ok(ics.includes("DTSTART:20261124T151600Z\r\n"));
  assert.ok(ics.includes("DTEND:20261124T154600Z\r\n"));
  assert.ok(!/\r\nDURATION:/.test(ics));
});

test("Cloudflare Worker handles /cal, /tide, /tides redirect, ETag/304, CORS, and OPEN_METEO_API_KEY", async () => {
  const originalFetch = globalThis.fetch;
  const fetchedUrls = [];
  const ctx = { waitUntil() {} };

  const sampleForecast = {
    timezone: "America/New_York",
    current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
    hourly_units: { temperature_2m: "°C", wind_speed_10m: "km/h", precipitation: "mm" },
    current: { time: "2026-12-27T12:00", temperature_2m: 5, apparent_temperature: 2, is_day: 1, weather_code: 0, wind_speed_10m: 12 },
    hourly: {
      time: Array.from({ length: 24 }, (_, h) => `2026-12-27T${String(h).padStart(2, "0")}:00`),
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
      time: ["2026-12-27"],
      sunrise: ["2026-12-27T07:12"],
      sunset: ["2026-12-27T16:17"],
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
    if (u.includes("api.weather.gov/alerts")) {
      return new Response(JSON.stringify({ features: [] }), { status: 200, headers: { "Content-Type": "application/geo+json" } });
    }
    if (u.includes("tidesandcurrents.noaa.gov/mdapi")) {
      return new Response(JSON.stringify({ stations: [{ name: "Beverly Harbor", state: "MA", timezonecorr: -5 }] }), { status: 200 });
    }
    if (u.includes("tidesandcurrents.noaa.gov/api/prod/datagetter")) {
      return new Response(JSON.stringify({ predictions: [{ t: "2026-12-27 10:15", v: "10.2", type: "H" }] }), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  try {
    // 1. /tides redirects cleanly to /tide.html
    const redir = await worker.fetch(new Request("https://sunblock.app/tides?lat=42.56&lon=-70.88"), {}, ctx);
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get("location"), "https://sunblock.app/tide.html?lat=42.56&lon=-70.88");

    // 2. Method / validation guards
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal", { method: "OPTIONS" }), {}, ctx)).status, 204);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal", { method: "POST" }), {}, ctx)).status, 405);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal?lat=999&lon=0"), {}, ctx)).status, 400);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/tide?id=bad!id"), {}, ctx)).status, 400);

    // 3. Valid /cal ICS response + ETag/304 + commercial API key routing + no s-maxage
    const calRes = await worker.fetch(
      new Request("https://sunblock.app/cal?lat=42.56&lon=-70.88&loc=Beverly%2C+MA&days=1"),
      { OPEN_METEO_API_KEY: "test-key" },
      ctx
    );
    assert.equal(calRes.status, 200);
    assert.equal(calRes.headers.get("content-type"), "text/calendar; charset=utf-8");
    assert.ok(!calRes.headers.get("cache-control").includes("s-maxage"));
    assert.ok(fetchedUrls.some((u) => u.startsWith("https://customer-api.open-meteo.com/") && u.includes("apikey=test-key")));
    const etag = calRes.headers.get("etag");
    assert.ok(etag);
    const body = await calRes.text();
    assert.ok(body.includes("BEGIN:VCALENDAR\r\n"));
    assert.ok(body.includes("SUMMARY:Now 41°F ☀️"));

    const notMod = await worker.fetch(
      new Request("https://sunblock.app/cal?lat=42.56&lon=-70.88&loc=Beverly%2C+MA&days=1", { headers: { "If-None-Match": etag } }),
      { OPEN_METEO_API_KEY: "test-key" },
      ctx
    );
    assert.equal(notMod.status, 304);

    // 4. Valid /tide ICS response
    const tideRes = await worker.fetch(new Request("https://sunblock.app/tide?id=8442417&days=1"), {}, ctx);
    assert.equal(tideRes.status, 200);
    assert.equal(tideRes.headers.get("content-type"), "text/calendar; charset=utf-8");
    const tideBody = await tideRes.text();
    assert.ok(tideBody.includes("Sunblock Tides (Beverly Harbor\\, MA)"));

    // 5. Static asset fallback via env.ASSETS
    const assetRes = await worker.fetch(
      new Request("https://sunblock.app/"),
      { ASSETS: { fetch: async () => new Response("<html>ok</html>", { status: 200 }) } },
      ctx
    );
    assert.equal(assetRes.status, 200);
    assert.equal(await assetRes.text(), "<html>ok</html>");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("WEATHER_KV L2 cache, stale-if-error, zero-upstream US ZIP lookup, and automatic US NOAA/NWS fallback", async () => {
  const originalFetch = globalThis.fetch;
  const kvStore = new Map();
  kvStore.set("zip:01", JSON.stringify({ "01915": [42.5704, -70.8677] }));
  const mockKv = {
    async get(key, type) {
      const val = kvStore.get(key);
      if (val === undefined) return null;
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
    shortForecast: h === 15 ? "Rain Showers" : "Sunny"
  }));

  // Verify pure normalizeNwsHourlyForecast
  const norm = normalizeNwsHourlyForecast(nwsPeriods, "America/New_York");
  assert.equal(norm.timezone, "America/New_York");
  assert.equal(norm.hourly.time.length, 24);
  assert.equal(Math.round(norm.hourly.temperature_2m[14]), 10);
  assert.equal(norm.hourly.weather_code[15], 80);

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
    const body1 = await res1.text();
    assert.ok(body1.includes("BEGIN:VCALENDAR\r\n"));
    assert.ok(body1.includes("↑ 50°F"));
    assert.ok(!calls.some((u) => u.includes("zippopotam")), "US ZIP must resolve from WEATHER_KV without Zippopotam");
    assert.ok(calls.some((u) => u.includes("forecast/hourly")), "Must fall back to NOAA/NWS when Open-Meteo returns 429");

    // 2. Stale KV entry served when BOTH Open-Meteo and NWS fail
    kvStore.set("c:/v1/om-weather/42.6,-70.9,14", JSON.stringify({ data: norm, freshUntil: Date.now() - 1000 }));
    globalThis.fetch = async () => new Response("Down", { status: 503 });
    const res2 = await worker.fetch(new Request("https://sunblock.app/cal?lat=42.57&lon=-70.87&loc=Beverly&days=1"), { WEATHER_KV: mockKv }, ctx);
    assert.equal(res2.status, 200);
    assert.ok((await res2.text()).includes("↑ 50°F"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
