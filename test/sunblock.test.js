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
  metNoSymbolToWmo,
  normalizeAirNowForecast,
  normalizeMetNoForecast,
  normalizeNwsHourlyForecast,
  normalizeOpenWeatherForecast,
  normalizeWeatherApiForecast,
  parseFiniteNumber,
  pm25ToUsAqi
} from "../server-ics.js";

import {
  buildClientTideModel,
  buildClientWeatherModel,
  buildOutlook365SubscribeUrl,
  buildOutlookSubscribeUrl,
  fetchWeatherPreview
} from "../public/sunblock-core.js";

import worker from "../worker.js";

test("calDateUTC, calDateStr, localIsoToUtc, timezone validation, US bounds, and NOAA timezones", () => {
  assert.equal(calDateUTC(new Date("2026-03-08T07:30:05Z")), "20260308T073005Z");
  assert.equal(calDateStr("2026-03-08T15:00"), "20260308T150000");
  assert.equal(calDateStr("2026-11-24 04:01"), "20261124T040100");
  assert.equal(calDateStr("invalid"), "");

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

  assert.equal(isUsCoordinates(42.56, -70.88), true);
  assert.equal(isUsCoordinates(25.76, -80.19), true);
  assert.equal(isUsCoordinates(13.44, 144.79), true);
  assert.equal(isUsCoordinates(-14.27, -170.70), true);
  assert.equal(isUsCoordinates(51.88, -176.65), true);
  assert.equal(isUsCoordinates(45.50, -73.57), false);
  assert.equal(isUsCoordinates(19.43, -99.13), false);
  assert.equal(isUsCoordinates(23.11, -82.36), false);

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

test("escapeIcsText, foldIcsLine, computeSolarTimes, pm25ToUsAqi, and Outlook subscribe helpers", () => {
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
  assert.equal(solarBoston.polar, "");

  const solarPolarNight = computeSolarTimes(69.65, 18.96, "2026-12-21", "Europe/Oslo");
  assert.equal(solarPolarNight.sunrise, "");
  assert.equal(solarPolarNight.polar, "night");

  const solarMidnightSun = computeSolarTimes(-77.85, 166.67, "2026-12-21", "Antarctica/McMurdo");
  assert.equal(solarMidnightSun.polar, "day");

  assert.equal(pm25ToUsAqi(8.0), 44);
  assert.equal(pm25ToUsAqi(40.0), 112);
  assert.equal(pm25ToUsAqi(150.0), 225);
  assert.equal(pm25ToUsAqi(null), null);
  assert.equal(pm25ToUsAqi(""), null);
  assert.equal(Number.isNaN(parseFiniteNumber(null)), true);
  assert.equal(Number.isNaN(parseFiniteNumber("")), true);
  assert.equal(Number.isNaN(parseFiniteNumber(false)), true);
  assert.equal(parseFiniteNumber(0), 0);
  assert.equal(normalizeAirNowForecast([{ DateForecast: "2026-07-01", AQI: null }, { DateForecast: "2026-07-02", AQI: "" }], ["2026-07-01T12:00"]), null);
  assert.equal(Number.isNaN(normalizeNwsHourlyForecast([{ startTime: "2026-07-01T12:00:00Z", temperature: null, temperatureUnit: "F", isDaytime: true }], "UTC").hourly.temperature_2m[0]), true);
  assert.equal(normalizeMetNoForecast({ properties: { timeseries: [{ time: "2026-07-01T12:00:00Z", data: { instant: { details: { air_temperature: null } } } }] } }, 51.5, -0.1, "UTC").hourly.temperature_2m.length, 0);
  assert.equal(Number.isNaN(normalizeWeatherApiForecast({ location: { tz_id: "UTC" }, current: { temp_c: null }, forecast: { forecastday: [{ date: "2026-07-01", hour: [{ time_epoch: 1782907200, time: "2026-07-01 12:00", temp_c: null, wind_degree: null }] }] } }, 51.5, -0.1).hourly.temperature_2m[0]), true);
  assert.equal(normalizeOpenWeatherForecast({ list: [{ dt: 1782907200, main: { temp: null } }] }, 51.5, -0.1, "UTC").hourly.temperature_2m.length, 0);

  assert.equal(metNoSymbolToWmo("heavysnowshowers_day"), 86);
  assert.equal(metNoSymbolToWmo("rainandthunder"), 95);
  assert.equal(metNoSymbolToWmo("clearsky_night"), 0);

  assert.ok(buildOutlookSubscribeUrl("https://sunblock.app/cal/", "Sunblock").startsWith("https://outlook.live.com/calendar/0/addfromweb?"));
  assert.ok(buildOutlook365SubscribeUrl("https://sunblock.app/cal/", "Sunblock").startsWith("https://outlook.office.com/calendar/0/addfromweb?"));
});

test("MET Norway, WeatherAPI, OpenWeatherMap, and AirNow normalizers produce accurate commercial-safe models", () => {
  // 1. MET Norway Locationforecast 2.0 (global hourly + 6-hourly max/min + measurable rain without fake %)
  const metSample = {
    properties: {
      timeseries: [
        {
          time: "2026-07-01T11:00:00Z",
          data: {
            instant: { details: { air_temperature: 22.0, apparent_air_temperature: 22.5, wind_speed: 4.0, wind_from_direction: 210, relative_humidity: 60, cloud_area_fraction: 10, ultraviolet_index_clear_sky: 7.4 } },
            next_1_hours: { summary: { symbol_code: "clearsky_day" }, details: { precipitation_amount: 0 } }
          }
        },
        {
          time: "2026-07-01T15:00:00Z",
          data: {
            instant: { details: { air_temperature: 19.0, apparent_air_temperature: 18.0, wind_speed: 6.0, wind_from_direction: 220, relative_humidity: 80, cloud_area_fraction: 95, ultraviolet_index_clear_sky: 5.0 } },
            next_1_hours: { summary: { symbol_code: "rain" }, details: { precipitation_amount: 2.4 } }
          }
        },
        {
          time: "2026-07-04T12:00:00Z",
          data: {
            instant: { details: { air_temperature: 18.0, wind_speed: 3.0, wind_from_direction: 180, relative_humidity: 55, cloud_area_fraction: 20, ultraviolet_index_clear_sky: 6.0 } },
            next_6_hours: { summary: { symbol_code: "fair_day" }, details: { air_temperature_max: 24.0, air_temperature_min: 17.5, precipitation_amount: 0 } }
          }
        }
      ]
    }
  };
  const metNorm = normalizeMetNoForecast(metSample, 51.51, -0.13, "Europe/London", new Date("2026-07-01T11:30:00Z"));
  assert.equal(metNorm.source, "met-no");
  assert.equal(metNorm.hasPrecipProb, false);
  assert.equal(metNorm.hasQpf, true);
  assert.ok(metNorm.hourly.temperature_2m.includes(24.0), "Must capture 6-hour max temp on days 3-10");
  assert.ok(metNorm.hourly.uv_index[0] > 7.0);
  assert.ok(metNorm.hourly.uv_index[1] < 2.5, "Cloud cover must attenuate clear-sky UV");

  const metModel = buildWeatherModel(metNorm, {
    latitude: 51.51,
    longitude: -0.13,
    address: "London, UK",
    minUV: 3,
    includeNow: true,
    includePrecip: true,
    nowDate: new Date("2026-07-01T11:30:00Z")
  });
  const rainEv = metModel.events.find((e) => e.kind === "precip");
  assert.ok(rainEv, "MET Norway measurable rain must emit precip event without fake %");
  assert.match(rainEv.summary, /Rain \(2\.4 mm\)/);
  assert.doesNotMatch(rainEv.summary, /0%/);
  const metIcs = buildWeatherIcs(metModel, "London, UK", new Date("2026-07-01T11:30:00Z"));
  assert.ok(metIcs.includes("Data from MET Norway (CC BY 4.0)"));

  // 2. WeatherAPI backup normalizer
  const waNorm = normalizeWeatherApiForecast({
    location: { tz_id: "Europe/London" },
    current: { last_updated_epoch: 1782903600, temp_c: 21, feelslike_c: 21, is_day: 1, wind_kph: 14, condition: { code: 1000 } },
    forecast: {
      forecastday: [{
        date: "2026-07-01",
        day: { totalprecip_mm: 1.5, daily_chance_of_rain: 70 },
        hour: [
          { time_epoch: 1782903600, time: "2026-07-01 12:00", temp_c: 23, feelslike_c: 23, is_day: 1, uv: 6, wind_kph: 15, gust_kph: 22, wind_degree: 200, chance_of_rain: 70, precip_mm: 1.5, condition: { code: 1189 } }
        ]
      }]
    }
  }, 51.51, -0.13, new Date(1782903600 * 1000));
  assert.equal(waNorm.source, "weatherapi");
  assert.equal(waNorm.hourly.weather_code[0], 63);
  assert.equal(waNorm.hourly.uv_index[0], 6);

  // 3. OpenWeatherMap backup normalizer
  const owmNorm = normalizeOpenWeatherForecast({
    list: [
      { dt: 1782903600, main: { temp: 20, feels_like: 19.5 }, pop: 0.8, rain: { "3h": 3.2 }, wind: { speed: 5, gust: 8, deg: 180 }, weather: [{ id: 501 }] }
    ]
  }, 51.51, -0.13, "Europe/London", new Date(1782903600 * 1000));
  assert.equal(owmNorm.source, "openweathermap");
  assert.equal(owmNorm.hourly.precipitation_probability[0], 80);
  assert.equal(owmNorm.hourly.precipitation[0], 3.2);
  assert.equal(owmNorm.hourly.weather_code[0], 63);

  // 4. EPA AirNow daily forecast normalizer
  const anAqi = normalizeAirNowForecast(
    [{ DateForecast: "2026-07-01 ", AQI: 122 }],
    ["2026-07-01T12:00", "2026-07-01T15:00"]
  );
  assert.equal(anAqi.source, "airnow");
  assert.equal(anAqi.hourly.us_aqi[0], 122);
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
    if (h === 2) continue;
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
    source: "met-no",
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

  const nowRef = new Date("2026-03-08T15:30:00Z");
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
  assert.equal(day0Warm.temp, 78);
  assert.match(day0Warm.summary, /UV 10/);
  assert.equal(day0Warm.utcStart, "20260308T190000Z");
  assert.equal(day0Warm.utcEnd, "20260308T200000Z");
  assert.equal(model.events.filter((e) => e.uid.includes("20260309") && e.kind === "cold").length, 0);

  const ics = buildWeatherIcs(model, "Beverly, MA", nowRef);
  assert.ok(ics.includes("COLOR:seagreen\r\n"));
  assert.ok(ics.includes("X-APPLE-CALENDAR-COLOR:#2d6a4f\r\n"));
  assert.ok(ics.includes("TRANSP:TRANSPARENT\r\n"));
  assert.ok(ics.includes("X-MICROSOFT-CDO-BUSYSTATUS:FREE\r\n"));
  assert.ok(ics.includes("LAST-MODIFIED:20260308T153000Z\r\n"));
  assert.ok(/\r\nSEQUENCE:\d+\r\n/.test(ics));
  assert.ok(!ics.includes("DTSTART;TZID="));
  assert.ok(!/\r\nDURATION:/.test(ics));

  // Null and stale (>2h) current suppress bogus "Now" card
  const nullCurrent = buildWeatherModel({
    ...mockData,
    current: { time: "2026-03-08T11:00", temperature_2m: null, apparent_temperature: null, is_day: 1, weather_code: 0 }
  }, { latitude: 42.56, longitude: -70.88, nowDate: nowRef });
  assert.equal(nullCurrent.events.find((e) => e.kind === "now"), undefined);

  const staleCurrent = buildWeatherModel(mockData, {
    latitude: 42.56,
    longitude: -70.88,
    nowDate: new Date("2026-03-08T19:00:00Z")
  });
  assert.equal(staleCurrent.events.find((e) => e.kind === "now"), undefined);

  // Nighttime Now + NWS alerts filtering + DST fall-back monotonic UTC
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
        { properties: { event: "Minor Statement", status: "Actual", severity: "Minor", onset: "2026-03-08T15:00:00-04:00", ends: "2026-03-09T10:00:00-04:00" } }
      ]
    }
  });
  assert.equal(nightAndAlerts.events.find((e) => e.kind === "now").summary, "Now 0°F 🌙");
  assert.equal(nightAndAlerts.events.filter((e) => e.kind === "alert").length, 1);

  const fallModel = buildWeatherModel({
    timezone: "America/New_York",
    hourly_units: { temperature_2m: "°F", wind_speed_10m: "mph", precipitation: "in" },
    hourly: {
      time: ["2026-11-01T00:00", "2026-11-01T01:00", "2026-11-01T01:00", "2026-11-01T02:00"],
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
  assert.doesNotMatch(fallModel.events.find((e) => e.kind === "allday").summary, /Polar night/);

  const clientModel = buildClientWeatherModel(mockData, {
    latitude: 42.56,
    longitude: -70.88,
    includeAqi: true,
    nowDate: nowRef,
    aqiData: { source: "airnow", hourly: { time: ["2026-03-08T13:00"], us_aqi: [135], pm2_5: [49.4] } }
  });
  assert.equal(clientModel.events.filter((e) => e.kind === "allday").length, 0);
  assert.ok(clientModel.dailySummary[0].briefing);
  assert.ok(clientModel.events.find((e) => e.kind === "aqi").description.includes("EPA AirNow"));

  const imp = convertMetricForecastToImperial({
    current: { temperature_2m: 20, apparent_temperature: 20, wind_speed_10m: 16.0934, wind_gusts_10m: 32.1869 },
    hourly: { temperature_2m: [0, 25], apparent_temperature: [0, 25], wind_speed_10m: [10], wind_gusts_10m: [20], precipitation: [25.4] },
    daily: { precipitation_sum: [12.7] }
  });
  assert.equal(Math.round(imp.current.temperature_2m), 68);
  assert.equal(parseMinAqi("1"), 101);
});

test("buildWeatherModel handles polar night (Tromso) and midnight sun (McMurdo)", () => {
  const times = Array.from({ length: 4 }, (_, i) => `2026-12-26T${String(i * 6).padStart(2, "0")}:00`);
  const temps = [1, -1, 4, 2];
  const zeros = [0, 0, 0, 0];
  const ones = [1, 1, 1, 1];

  // Even on 4-step sparse 6-hourly MET Norway days, daily.polar flags Polar night & 24h daylight accurately
  const polar = buildWeatherModel({
    source: "met-no",
    timezone: "Europe/Oslo",
    current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
    hourly_units: { temperature_2m: "°C", wind_speed_10m: "km/h", precipitation: "mm" },
    hourly: { time: times, temperature_2m: temps, apparent_temperature: temps, is_day: zeros, uv_index: zeros, weather_code: zeros, precipitation_probability: zeros, precipitation: zeros, wind_speed_10m: [8, 8, 8, 8], wind_gusts_10m: [12, 12, 12, 12], wind_direction_10m: [180, 180, 180, 180] },
    daily: { time: ["2026-12-26"], sunrise: [""], sunset: [""], polar: ["night"], precipitation_sum: [0], precipitation_probability_max: [0] }
  }, { latitude: 69.65, longitude: 18.96, address: "Tromso", includeNow: false, includeSun: true });

  assert.match(polar.events.find((e) => e.kind === "allday").summary, /🌙 4°\/-1° · Polar night/);
  assert.equal(polar.events.find((e) => e.kind === "sun"), undefined);

  const midnight = buildWeatherModel({
    source: "met-no",
    timezone: "Antarctica/McMurdo",
    current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
    hourly_units: { temperature_2m: "°C", wind_speed_10m: "km/h", precipitation: "mm" },
    hourly: { time: times, temperature_2m: temps, apparent_temperature: temps, is_day: ones, uv_index: [2, 2, 2, 2], weather_code: zeros, precipitation_probability: zeros, precipitation: zeros, wind_speed_10m: [8, 8, 8, 8], wind_gusts_10m: [12, 12, 12, 12], wind_direction_10m: [180, 180, 180, 180] },
    daily: { time: ["2026-12-26"], sunrise: [""], sunset: [""], polar: ["day"], precipitation_sum: [0], precipitation_probability_max: [0] }
  }, { latitude: -77.85, longitude: 166.67, address: "McMurdo", includeNow: false, includeSun: true });

  assert.match(midnight.events.find((e) => e.kind === "allday").summary, /☀️ 4°\/-1° · 24h daylight/);
  assert.equal(midnight.events.find((e) => e.kind === "sun"), undefined);
});

test("buildTideModel handles unified GMT metric NOAA data, -0.0 clamp, diurnal tides, and RFC 5545 output", () => {
  const gmtMetricPreds = [
    { t: "2026-11-24 03:10", v: "2.77", type: "H" },
    { t: "2026-11-24 09:01", v: "-0.004", type: "L" },
    { t: "2026-11-24 15:16", v: "3.289", type: "H" },
    { t: "2026-11-24 21:42", v: "-0.351", type: "L" },
    { t: "2026-11-25 14:30", v: "0.42", type: "H" }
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
  assert.ok(Math.abs(fullFt.dailySummary[1].maxHigh - 1.38) < 0.02);
  assert.equal(fullFt.dailySummary[1].minLow, null);
  assert.ok(fullFt.events.find((e) => e.uid.includes("20261125-summary")));
  const nearZeroLow = fullFt.events.find((e) => e.kind === "low" && e.utcStart === "20261124T090100Z");
  assert.ok(nearZeroLow.summary.includes("0.0 ft") && !nearZeroLow.summary.includes("-0.0"));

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
});

test("Cloudflare Worker uses zero Open-Meteo: NWS (US), MET Norway (Global), WeatherAPI/OWM backups, GeoNames KV, AQI, and tides", async () => {
  const originalFetch = globalThis.fetch;
  const fetchedUrls = [];
  const ctx = { waitUntil() {} };
  const kvStore = new Map();
  kvStore.set("zip:01", JSON.stringify({ "01915": [42.5704, -70.8677] }));
  kvStore.set("city:po", JSON.stringify([
    ["Portland", "OR", "US", 45.523, -122.676, 652503],
    ["Portland", "ME", "US", 43.661, -70.255, 68408]
  ]));
  kvStore.set("city:lo", JSON.stringify([
    ["London", "England", "GB", 51.509, -0.126, 8961989]
  ]));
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

  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  const nowHourUtc = now.getUTCHours();

  const nwsPeriods = Array.from({ length: 24 }, (_, h) => ({
    startTime: `${todayIso}T${String(h).padStart(2, "0")}:00:00Z`,
    isDaytime: h >= 12 && h <= 21,
    temperature: h === 18 ? 50 : 38,
    temperatureUnit: "F",
    probabilityOfPrecipitation: { value: h === 19 ? 70 : 10 },
    relativeHumidity: { value: 55 },
    windSpeed: "10 mph",
    windDirection: "NW",
    shortForecast: h === 19 ? "Rain Showers" : "Sunny"
  }));

  const metSeries = Array.from({ length: 24 }, (_, h) => ({
    time: `${todayIso}T${String(h).padStart(2, "0")}:00:00Z`,
    data: {
      instant: { details: { air_temperature: h === 14 ? 12 : 6, apparent_air_temperature: 5, wind_speed: 3.5, wind_from_direction: 200, relative_humidity: 70, cloud_area_fraction: 20, ultraviolet_index_clear_sky: 4 } },
      next_1_hours: { summary: { symbol_code: h === 16 ? "rain" : "fair_day" }, details: { precipitation_amount: h === 16 ? 1.8 : 0 } }
    }
  }));

  let failNws = false;
  let failMetNo = false;
  let failWeatherApi = false;

  globalThis.fetch = async (url) => {
    const u = String(url);
    fetchedUrls.push(u);
    assert.ok(!u.includes("open-meteo.com"), `Open-Meteo must never be called: ${u}`);

    if (u.includes("api.weather.gov/points/")) {
      if (failNws) return new Response("Down", { status: 503 });
      return new Response(JSON.stringify({ properties: { timeZone: "America/New_York", forecastHourly: "https://api.weather.gov/gridpoints/BOX/76,111/forecast/hourly" } }), { status: 200 });
    }
    if (u.includes("forecast/hourly")) {
      if (failNws) return new Response("Down", { status: 503 });
      return new Response(JSON.stringify({ properties: { periods: nwsPeriods } }), { status: 200 });
    }
    if (u.includes("api.weather.gov/alerts")) {
      return new Response(JSON.stringify({ features: [] }), { status: 200 });
    }
    if (u.includes("api.met.no/weatherapi/locationforecast/2.0/complete")) {
      if (failMetNo) return new Response("Down", { status: 503 });
      return new Response(JSON.stringify({ properties: { timeseries: metSeries } }), { status: 200 });
    }
    if (u.includes("api.weatherapi.com/v1/forecast.json")) {
      if (failWeatherApi) return new Response("Down", { status: 503 });
      return new Response(JSON.stringify({
        location: { tz_id: "Europe/London" },
        current: { last_updated_epoch: Math.floor(now.getTime() / 1000), temp_c: 11, feelslike_c: 10, is_day: 1, wind_kph: 14, condition: { code: 1000 }, air_quality: { pm2_5: 42 } },
        forecast: { forecastday: [{ date: todayIso, day: { totalprecip_mm: 0, daily_chance_of_rain: 0 }, hour: [{ time_epoch: Math.floor(now.getTime() / 1000), time: `${todayIso} ${String(nowHourUtc).padStart(2, "0")}:00`, temp_c: 11, feelslike_c: 10, is_day: 1, uv: 3, wind_kph: 14, gust_kph: 18, wind_degree: 200, chance_of_rain: 0, precip_mm: 0, condition: { code: 1000 } }] }] }
      }), { status: 200 });
    }
    if (u.includes("api.openweathermap.org/data/2.5/forecast")) {
      return new Response(JSON.stringify({
        list: [{ dt: Math.floor(now.getTime() / 1000), main: { temp: 10, feels_like: 9 }, pop: 0.2, wind: { speed: 4, gust: 6, deg: 180 }, weather: [{ id: 800 }] }]
      }), { status: 200 });
    }
    if (u.includes("airnowapi.org/aq/forecast")) {
      return new Response(JSON.stringify([{ DateForecast: todayIso, AQI: 130 }]), { status: 200 });
    }
    if (u.includes("stations.json?type=tidepredictions")) {
      const stations = Array.from({ length: 105 }, (_, i) => ({ id: String(8440000 + i), name: `Harbor ${i}`, state: "MA", lat: 42.5 + i * 0.001, lng: -70.8, timezonecorr: -5 }));
      return new Response(JSON.stringify({ stations }), { status: 200 });
    }
    if (u.includes("tidesandcurrents.noaa.gov/mdapi")) {
      if (u.includes("9999999")) return new Response("Not Found", { status: 404 });
      return new Response(JSON.stringify({ stations: [{ name: "Beverly Harbor", state: "MA", timezonecorr: -5 }] }), { status: 200 });
    }
    if (u.includes("tidesandcurrents.noaa.gov/api/prod/datagetter")) {
      if (u.includes("station=9999999")) return new Response(JSON.stringify({ error: { message: "No Predictions data was found" } }), { status: 200 });
      return new Response(JSON.stringify({ predictions: [{ t: `${todayIso} 15:15`, v: "3.11", type: "H" }] }), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  };

  try {
    // 1. /health reports commercial-open stack
    const healthOk = await worker.fetch(new Request("https://sunblock.app/health"), { WEATHER_KV: mockKv, AIRNOW_API_KEY: "k" }, ctx);
    assert.equal(healthOk.status, 200);
    const hj = await healthOk.json();
    assert.equal(hj.weatherMode, "commercial-open");
    assert.equal(hj.providers.us, "noaa-nws");
    assert.equal(hj.providers.global, "met-no");
    assert.equal(hj.providers.geocoding, "geonames-kv+census-zcta5");
    assert.deepEqual(hj.providers.aqi, ["airnow"]);

    // 2. /geo returns Cloudflare cf edge metadata without wildcard CORS
    const geoReq = new Request("https://sunblock.app/geo");
    Object.defineProperty(geoReq, "cf", {
      value: { city: "Beverly", region: "Massachusetts", regionCode: "MA", country: "US", latitude: "42.56", longitude: "-70.88", timezone: "America/New_York" }
    });
    const geoRes = await worker.fetch(geoReq, {}, ctx);
    assert.equal(geoRes.headers.get("access-control-allow-origin"), null);
    assert.equal((await geoRes.json()).city, "Beverly");
    const geoOptRes = await worker.fetch(new Request("https://sunblock.app/geo", { method: "OPTIONS" }), {}, ctx);
    assert.equal(geoOptRes.status, 405);

    // 3. Zero-upstream GeoNames KV + US Census ZIP geocoding
    fetchedUrls.length = 0;
    const meGeo = await worker.fetch(new Request("https://sunblock.app/api/geocode?q=Portland%2C+ME"), { WEATHER_KV: mockKv }, ctx);
    assert.equal((await meGeo.json()).results[0].name, "Portland, ME");
    const lonGeo = await worker.fetch(new Request("https://sunblock.app/api/geocode?q=London"), { WEATHER_KV: mockKv }, ctx);
    assert.equal((await lonGeo.json()).results[0].country, "GB");
    assert.equal(fetchedUrls.length, 0, "GeoNames KV search must make zero upstream HTTP calls");

    // 4. US primary = NOAA/NWS + AirNow AQI + weak ETag 304
    const usCal = await worker.fetch(
      new Request("https://sunblock.app/cal?zip=01915&days=1&aqi=1"),
      { WEATHER_KV: mockKv, AIRNOW_API_KEY: "test-airnow" },
      ctx
    );
    assert.equal(usCal.status, 200);
    assert.equal(usCal.headers.get("x-sunblock-source"), "noaa-nws");
    const usBody = await usCal.text();
    assert.ok(usBody.includes("NOAA/NWS (Public Domain)"));
    assert.ok(usBody.includes("AQI 130"));
    const etag = usCal.headers.get("etag");
    const res304 = await worker.fetch(
      new Request("https://sunblock.app/cal?zip=01915&days=1&aqi=1", { headers: { "If-None-Match": etag.replace(/^W\//, "") } }),
      { WEATHER_KV: mockKv, AIRNOW_API_KEY: "test-airnow" },
      ctx
    );
    assert.equal(res304.status, 304);

    // 5. US NWS outage -> automatic keyless fallback to MET Norway
    failNws = true;
    const usFallback = await worker.fetch(
      new Request("https://sunblock.app/cal?lat=42.56&lon=-70.88&loc=Beverly&days=1"),
      {},
      ctx
    );
    assert.equal(usFallback.status, 200);
    assert.equal(usFallback.headers.get("x-sunblock-source"), "met-no");
    failNws = false;

    // 6. Global primary = MET Norway (with tz-lookup Europe/London)
    const ukCal = await worker.fetch(
      new Request("https://sunblock.app/cal?lat=51.51&lon=-0.13&loc=London&units=C&days=1"),
      {},
      ctx
    );
    assert.equal(ukCal.status, 200);
    assert.equal(ukCal.headers.get("x-sunblock-source"), "met-no");
    const ukBody = await ukCal.text();
    assert.ok(ukBody.includes("X-WR-TIMEZONE:Europe/London\r\n"));
    assert.ok(ukBody.includes("Data from MET Norway (CC BY 4.0)"));

    // 7. Global MET Norway outage -> automatic fallback to WeatherAPI -> OpenWeatherMap
    failMetNo = true;
    const waBackup = await worker.fetch(
      new Request("https://sunblock.app/cal?lat=51.51&lon=-0.13&loc=London&units=C&days=1"),
      { WEATHERAPI_KEY: "test-wa" },
      ctx
    );
    assert.equal(waBackup.status, 200);
    assert.equal(waBackup.headers.get("x-sunblock-source"), "weatherapi");

    failWeatherApi = true;
    const owmBackup = await worker.fetch(
      new Request("https://sunblock.app/cal?lat=51.51&lon=-0.13&loc=London&units=C&days=1"),
      { WEATHERAPI_KEY: "test-wa", OPENWEATHER_API_KEY: "test-owm" },
      ctx
    );
    assert.equal(owmBackup.status, 200);
    assert.equal(owmBackup.headers.get("x-sunblock-source"), "openweathermap");
    failMetNo = false;
    failWeatherApi = false;

    // 8. /api/preview reports aqiAvailable dynamically + /api/tide + validation + HTML CSP without open-meteo
    const prevNoAqi = await worker.fetch(new Request("https://sunblock.app/api/preview?lat=51.51&lon=-0.13"), {}, ctx);
    assert.equal((await prevNoAqi.json()).aqiAvailable, false);
    const prevWithAqi = await worker.fetch(new Request("https://sunblock.app/api/preview?lat=51.51&lon=-0.13"), { OPENAQ_API_KEY: "k" }, ctx);
    assert.equal((await prevWithAqi.json()).aqiAvailable, true);

    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal?lat=42.56"), {}, ctx)).status, 400);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/cal?address=NowhereXYZ"), { WEATHER_KV: mockKv }, ctx)).status, 404);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/tide?id=9999999"), {}, ctx)).status, 404);
    assert.equal((await worker.fetch(new Request("https://sunblock.app/tide?id=8442417&days=1"), {}, ctx)).status, 200);

    const rootRes = await worker.fetch(
      new Request("https://sunblock.app/"),
      { ASSETS: { fetch: async () => new Response("<html>ok</html>", { status: 200 }) } },
      ctx
    );
    assert.equal(rootRes.status, 200);
    assert.ok(!rootRes.headers.get("content-security-policy").includes("open-meteo"));

    // 9. fetchWeatherPreview caches unavailable AQI responses instead of re-fetching on every toggle
    let previewCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).startsWith("/api/preview")) {
        previewCalls++;
        return new Response(JSON.stringify({
          forecast: { timezone: "UTC", source: "met-no", hourly: { time: [`${todayIso}T12:00`], temperature_2m: [20], apparent_temperature: [20], is_day: [1], uv_index: [2], weather_code: [0], precipitation_probability: [0], precipitation: [0], wind_speed_10m: [5], wind_gusts_10m: [8], wind_direction_10m: [180] }, daily: { time: [todayIso], sunrise: [""], sunset: [""], precipitation_sum: [0], precipitation_probability_max: [0] } },
          aqi: null,
          aqiAvailable: true,
          alerts: null,
          source: "met-no",
          stale: false
        }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };
    await fetchWeatherPreview({ lat: 12.34, lon: 56.78, units: "C", includeAqi: true });
    await fetchWeatherPreview({ lat: 12.34, lon: 56.78, units: "F", includeAqi: true });
    assert.equal(previewCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
