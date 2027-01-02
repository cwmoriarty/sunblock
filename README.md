# Sunblock

Daily weather briefings and NOAA tide calendars for Apple Calendar, Google Calendar, and Outlook (`https://sunblock.app`).

## Architecture

Single repository running on **Cloudflare Workers + Static Assets + KV** with commercially permissible open weather and geographic data:

- `worker.js` — Edge HTTP router for `/cal` (weather `.ics`/JSON), `/tide` (NOAA tide `.ics`/JSON), `/tides` redirect, `/geo` (`request.cf`), `/api/preview`, `/api/tide`, `/api/geocode`, `/api/stations.json`, and `/health`.
  - **Weather provider waterfall:** US uses **NOAA/NWS** (public domain) → **MET Norway** (CC BY 4.0) → optional **WeatherAPI** / **OpenWeatherMap** backups → `WEATHER_KV` stale backup. Global uses **MET Norway** → optional **WeatherAPI** / **OpenWeatherMap** → `WEATHER_KV` stale backup.
  - **Geocoding:** 33,791 US Census ZCTA5 ZIPs + 70,267 GeoNames `cities5000` (CC BY 4.0) stored in `WEATHER_KV` for zero-upstream search, with optional GeoNames API, WeatherAPI, and OpenWeatherMap backups.
- `server-ics.js` — Worker-only RFC 5545 `.ics` serializer, NOAA astronomical solar calculator, and provider normalizers (NOAA/NWS, MET Norway, WeatherAPI, OpenWeatherMap, AirNow, OpenAQ).
- `public/sunblock-engine.js` — Shared zero-dependency ESM weather, NWS alert, AQI, and unified GMT NOAA tide engine.
- `public/sunblock-core.js` — Browser client helpers for `/geo`, `/api/*`, platform detection, clipboard, and local SWR caching.
- `public/index.html`, `public/tide.html`, `public/legal.html` — Vintage macOS Calendar preview with `Weather | Tides` mode switcher.

## Development & Deploy

```bash
npm install
npm run check
npm run dev
npm run deploy
```

Optional commercial backup secrets (via `npx wrangler secret put <NAME>`):
- `WEATHERAPI_KEY` — Adds WeatherAPI.com as a backup weather, global search, and AQI provider.
- `OPENWEATHER_API_KEY` — Adds OpenWeatherMap as a backup weather and global search provider.
- `AIRNOW_API_KEY` — Enables official EPA AirNow US air quality forecasts.
- `OPENAQ_API_KEY` — Enables OpenAQ v3 global air quality lookups.
- `GEONAMES_USERNAME` — Enables GeoNames web search fallback for villages under 5,000 population.
