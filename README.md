# Sunblock

Daily weather briefings and NOAA tide calendars for Apple Calendar, Google Calendar, and Outlook (`https://sunblock.app`).

## Architecture

Single repository running on **Cloudflare Workers + Static Assets**:

- `worker.js` — Edge HTTP handler for `/cal` (weather `.ics`/JSON), `/tide` (NOAA tide `.ics`/JSON), `/tides` redirect, ETag/304, and Cloudflare edge caching (`caches.default`).
- `public/sunblock-engine.js` — Shared zero-dependency ESM weather, NWS alert, AQI, NOAA tide, and RFC 5545 `.ics` engine imported by both the Worker and the browser preview.
- `public/sunblock-core.js` — Browser-only geolocation, search, NOAA station directory, and localStorage cache helpers.
- `public/index.html` & `public/tide.html` — Vintage macOS Calendar preview with `Weather | Tides` mode switcher.

## Development & Deploy

```bash
npm install
npm test
npm run dev
npm run deploy
```

Optional Worker secrets (via `npx wrangler secret put <NAME>`):
- `OPEN_METEO_API_KEY` — Switches Open-Meteo requests to the commercial API endpoints.
- `ALLOW_NOMINATIM_FALLBACK` — Set to `"1"` only if you want OpenStreetMap Nominatim as a last-resort server geocoder.
