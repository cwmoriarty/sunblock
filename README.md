# Sunblock

Daily weather briefings and NOAA tide calendars for Apple Calendar, Google Calendar, and Outlook (`https://sunblock.app`).

## Architecture

Single repository running on **Cloudflare Workers + Static Assets + KV**:

- `worker.js` — Edge HTTP router for `/cal` (weather `.ics`/JSON), `/tide` (NOAA tide `.ics`/JSON), `/tides` redirect, `/geo` (`request.cf`), `/api/preview`, `/api/tide`, `/api/geocode`, `/api/stations.json`, and `/health`, with Cloudflare Tiered Workers Cache, single-flight coalescing, KV stale-if-error backup, 33,791 US Census ZIPs in `WEATHER_KV`, and `API_LIMITER`.
- `server-ics.js` — Worker-only RFC 5545 `.ics` serializer, NOAA astronomical solar calculator, and NOAA/NWS hourly forecast normalizer.
- `public/sunblock-engine.js` — Shared zero-dependency ESM weather, NWS alert, AQI, and unified GMT NOAA tide engine imported by both the Worker and the browser preview.
- `public/sunblock-core.js` — Browser client helpers for `/geo`, `/api/*`, platform detection, clipboard, and local SWR caching.
- `public/index.html`, `public/tide.html`, `public/legal.html` — Vintage macOS Calendar preview with `Weather | Tides` mode switcher.

## Development & Deploy

```bash
npm install
npm run check
npm run dev
npm run deploy
```

Optional Worker secrets/vars (via `npx wrangler secret put <NAME>`):
- `OPEN_METEO_API_KEY` — Switches Open-Meteo requests to the commercial API endpoints.
- `US_WEATHER_PROVIDER` — Set to `"nws"` to use NOAA/NWS as the primary US forecast source (automatic fallback when Open-Meteo errors is always enabled).
- `ALLOW_NOMINATIM_FALLBACK` — Set to `"1"` only if you want OpenStreetMap Nominatim as a last-resort server geocoder.
