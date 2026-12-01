# Raksha Connect — India Emergency Help

Raksha Connect is a full-stack, English-language emergency-directory web application. The browser uses HTML, CSS, and JavaScript; a Node.js server owns the SQLite directory and proxies/caches map requests.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/yashrgk/raksha-connect)

## Requirements

- Node.js 22.15 or newer. The app uses Node's built-in `node:sqlite`; there are no npm dependencies.
- Internet access for the OpenStreetMap geocoder/place search.
- HTTPS in production. Browser geolocation works on `localhost` during development and requires a secure origin when deployed.

## Run locally

```powershell
npm start
```

Open `http://localhost:3000`. To reload the server automatically during development, use `npm run dev`.

The SQLite database is created at `.data/sahara.sqlite` and survives server restarts. On first startup, national seed entries from `data/helplines.json` are inserted. Keep `.data` on persistent storage when deploying and back it up.

### One-click Render preview

Click the **Deploy to Render** button above, sign in to Render, and provide a contact email for `NOMINATIM_CONTACT` when prompted. The Blueprint creates a free Node.js Web Service and uses `/api/health` for deployment checks. When deployment finishes, Render will display your public `onrender.com` URL. The service uses manual deploys, so future GitHub pushes will not redeploy without your approval.

This free preview is not production-grade: Render can spin it down while idle, and its filesystem is ephemeral. SQLite is recreated from the bundled seed after restarts, so administrative database edits and cached data are not durable. Reliable ongoing use requires paid persistent storage or a database migration. Review Render's current pricing and approve charges in your account before selecting a paid option. Do not rely on this directory or public map-data endpoint as the sole source during an emergency.

### If localhost shows an HTML/API error

Run `npm start` in a terminal opened at the project root and visit `http://localhost:3000`. Do not open `index.html` directly or use VS Code Live Server/a static preview: those serve the frontend without the Node API, so requests to `/api/...` may receive an HTML page. Check `http://localhost:3000/api/health`; it must return JSON with `"status":"ok"`. If the server reports that port 3000 is already in use, stop the other process using that port or set `PORT` to another available port and open that port instead.

## Application features

- SQLite-backed helpline directory and API search (`GET /api/helplines`).
- Click-to-call links; the phone/device still asks the user to confirm the call.
- Permission-based browser location and manual Indian city/area/pincode lookup.
- Nearby hospitals and police stations (`GET /api/places`) with distance, mapped contact details when present, and directions.
- Server-side Nominatim rate limiting, short-lived in-memory result caching, and basic per-IP request limits.
- Protected helpline upsert endpoint (`PUT /api/admin/helplines`) for a central directory update workflow.
- Security headers and input validation on API endpoints.

## Maintain the helpline directory

The initial directory is in `data/helplines.json`. Review every number, service description, and source against the current official service before publishing changes. Records with `verified: true` have a source reference; that flag does **not** mean an automated, current verification has been performed.

For central updates, configure a strong server-only `ADMIN_API_TOKEN`. Example for PowerShell:

```powershell
$env:ADMIN_API_TOKEN = "replace-with-a-long-random-secret"
$env:NOMINATIM_CONTACT = "maintainer@example.org"
npm start
```

Then send an authenticated JSON `PUT` request to `/api/admin/helplines` with a record from `data/helplines.json` (or a new record). The API validates the input and writes it to SQLite. Never put the admin token in browser JavaScript or commit it to source control.

## Map data and production deployment

The server calls OpenStreetMap's public Nominatim service and applies a process-wide request interval/cache. This is appropriate for development and small deployments only. Public geocoding endpoints can rate-limit, change, or be unavailable and do not provide an uptime contract. For a public/high-traffic emergency service, choose a contracted or self-hosted geocoding/places provider, review its terms, configure the provider endpoint on the server, and monitor it. Location or typed area is sent to the map provider to return results; the application does not write user locations to SQLite. Cached nearby results exist temporarily in server memory.

Deploy behind a TLS-enabled reverse proxy/platform with a persistent disk/volume, `PORT`, `ADMIN_API_TOKEN`, and `NOMINATIM_CONTACT` configured as environment variables. Set `TRUST_PROXY=1` only if that trusted proxy sets `X-Forwarded-For`; do not enable it when the Node server is directly reachable. Geolocation will not work over an insecure public HTTP origin.

### Nearby search returns `Unexpected token '<'` or an HTML response

The browser expected JSON from `/api/places`, but the hosting service returned an HTML page instead. This commonly happens when the project is deployed as a **static site**: static hosting serves `index.html` for `/api/...` instead of running this Node.js server. It can also happen if a reverse proxy routes `/api` away from the Node process.

Deploy this repository as a **Node.js Web Service**, not a static site:

- Build command: `npm install`
- Start command: `npm start`
- Health check: `/api/health`

After deployment, open `https://YOUR-SERVICE-URL/api/health`. It must return JSON containing `"status":"ok"`. If it displays an HTML page, fix the service type or `/api` routing before retrying nearby search. The browser now shows this deployment hint rather than a raw JSON parser error. Upstream map-provider rate limits are reported separately.

## Important directory coverage limitation

This release is a working full-stack application, but its initial seed is **not a complete, verified list of every Indian national and state/UT helpline**. The state selector currently explains that limitation; it does not invent local numbers. Build and review the state-wise directory from current official state/UT sources before representing it as comprehensive or using it as a life-critical authority. Nearby-place data can also omit entries or contact numbers. In an emergency, dial 112.

## Checks

```powershell
npm run check
```
