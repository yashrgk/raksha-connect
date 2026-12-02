import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, ".data");
const DATABASE_PATH = path.join(DATA_DIR, "sahara.sqlite");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const GEOCODER_URL = "https://nominatim.openstreetmap.org/search";
const PUBLIC_NOMINATIM = process.env.NOMINATIM_URL || GEOCODER_URL;
const PHOTON_URL = process.env.PHOTON_URL || "https://photon.komoot.io/api/";
const DEFAULT_OVERPASS_URLS = [
  "https://overpass.openstreetmap.fr/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const CONFIGURED_OVERPASS_URLS = (process.env.OVERPASS_URLS || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const OVERPASS_URLS = CONFIGURED_OVERPASS_URLS.length
  ? [...new Set(CONFIGURED_OVERPASS_URLS)]
  : DEFAULT_OVERPASS_URLS;
const USER_AGENT = `RakshaConnect/1.0 (${process.env.NOMINATIM_CONTACT || "contact not configured"})`;
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const MAX_BODY_BYTES = 16 * 1024;
const ALLOWED_CATEGORIES = new Set([
  "emergency",
  "health",
  "women",
  "child",
  "cyber",
  "senior",
  "travel",
  "utility",
]);
const PUBLIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
]);
const requestWindows = new Map();
const responseCache = new Map();

mkdirSync(DATA_DIR, { recursive: true });

const database = new DatabaseSync(DATABASE_PATH);
database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS helplines (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    number TEXT NOT NULL,
    category TEXT NOT NULL,
    category_label TEXT NOT NULL,
    availability TEXT NOT NULL,
    coverage TEXT NOT NULL,
    icon TEXT NOT NULL,
    source TEXT NOT NULL,
    source_url TEXT NOT NULL,
    keywords TEXT NOT NULL DEFAULT '',
    verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS helplines_category_idx ON helplines(category);
`);

function stableSeedId(item) {
  const phone = item.number.replace(/\D/g, "");
  const name = item.name.toLocaleLowerCase("en").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${name}-${phone}`.slice(0, 120);
}

function validateHelpline(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return "JSON object required.";
  if (typeof item.name !== "string" || item.name.trim().length < 2 || item.name.length > 120) return "name must be 2–120 characters.";
  if (typeof item.number !== "string" || !/^[+\d][\d\s*#,;().-]{1,30}$/.test(item.number)) return "number must be a dialable phone number.";
  if (!ALLOWED_CATEGORIES.has(item.category)) return "category is not supported.";
  for (const field of ["categoryLabel", "availability", "coverage", "icon", "source"]) {
    if (typeof item[field] !== "string" || item[field].trim().length === 0 || item[field].length > 240) {
      return `${field} is required and must be at most 240 characters.`;
    }
  }
  try {
    const sourceUrl = new URL(item.sourceUrl);
    if (sourceUrl.protocol !== "https:") return "sourceUrl must use HTTPS.";
  } catch {
    return "sourceUrl must be a valid HTTPS URL.";
  }
  if (item.keywords !== undefined && (typeof item.keywords !== "string" || item.keywords.length > 1000)) {
    return "keywords must be a string of at most 1000 characters.";
  }
  if (item.verified !== undefined && typeof item.verified !== "boolean") return "verified must be a boolean.";
  return null;
}

function saveHelpline(item, id) {
  const validationError = validateHelpline(item);
  if (validationError) return validationError;

  database.prepare(`
    INSERT INTO helplines (
      id, name, number, category, category_label, availability, coverage, icon,
      source, source_url, keywords, verified, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      number = excluded.number,
      category = excluded.category,
      category_label = excluded.category_label,
      availability = excluded.availability,
      coverage = excluded.coverage,
      icon = excluded.icon,
      source = excluded.source,
      source_url = excluded.source_url,
      keywords = excluded.keywords,
      verified = excluded.verified,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    id,
    item.name.trim(),
    item.number.trim(),
    item.category,
    item.categoryLabel.trim(),
    item.availability.trim(),
    item.coverage.trim(),
    item.icon.trim(),
    item.source.trim(),
    item.sourceUrl,
    item.keywords || "",
    item.verified ? 1 : 0,
  );
  return null;
}

function seedHelplines() {
  const seedVersion = database.prepare("SELECT value FROM app_meta WHERE key = 'helpline_seed_version'").get();
  if (seedVersion?.value === "2") return;

  const helplines = JSON.parse(readFileSyncSeed());
  database.exec("BEGIN IMMEDIATE");
  try {
    helplines.forEach((item) => {
      const existing = database.prepare(
        "SELECT id FROM helplines WHERE number = ? AND category = ? ORDER BY updated_at DESC LIMIT 1",
      ).get(item.number, item.category);
      const error = saveHelpline(item, existing?.id || stableSeedId(item));
      if (error) throw new Error(`Invalid helpline seed "${item.name}": ${error}`);
    });
    database.prepare(`
      INSERT INTO app_meta (key, value) VALUES ('helpline_seed_version', '2')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run();
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function readFileSyncSeed() {
  const seedPath = path.join(ROOT, "data", "helplines.json");
  if (!existsSync(seedPath)) throw new Error("Missing required seed file: data/helplines.json");
  return readFileSync(seedPath);
}

seedHelplines();
if (!process.env.NOMINATIM_CONTACT) {
  console.warn("Set NOMINATIM_CONTACT to an operator contact before deploying.");
}

function helplineFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    number: row.number,
    category: row.category,
    categoryLabel: row.category_label,
    availability: row.availability,
    coverage: row.coverage,
    icon: row.icon,
    source: row.source,
    sourceUrl: row.source_url,
    keywords: row.keywords,
    verified: Boolean(row.verified),
    updatedAt: row.updated_at,
  };
}

function sendJson(response, statusCode, payload, headers = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    ...headers,
  });
  response.end(body);
}

function sendError(response, statusCode, message) {
  sendJson(response, statusCode, { error: message });
}

function applySecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Permissions-Policy", "geolocation=(self)");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  );
}

function clientAddress(request) {
  if (process.env.TRUST_PROXY === "1") {
    const forwardedFor = request.headers["x-forwarded-for"];
    if (typeof forwardedFor === "string" && forwardedFor.length <= 512) {
      return forwardedFor.split(",")[0].trim() || "unknown";
    }
  }
  return request.socket.remoteAddress || "unknown";
}

function enforceRequestRate(request, response) {
  const now = Date.now();
  const address = clientAddress(request);
  let window = requestWindows.get(address);
  if (!window || window.expiresAt <= now) {
    window = { count: 0, expiresAt: now + 60_000 };
    requestWindows.set(address, window);
  }
  window.count += 1;
  if (requestWindows.size > 2000) {
    for (const [key, value] of requestWindows) {
      if (value.expiresAt <= now) requestWindows.delete(key);
    }
  }
  if (window.count <= 120) return true;
  sendError(response, 429, "Too many requests. Please retry in a minute.");
  return false;
}

function cached(key) {
  const entry = responseCache.get(key);
  if (!entry || entry.expiresAt <= Date.now()) {
    responseCache.delete(key);
    return undefined;
  }
  responseCache.delete(key);
  responseCache.set(key, entry);
  return entry.value;
}

function cache(key, value, ttlMs = CACHE_TTL_MS) {
  responseCache.delete(key);
  responseCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (responseCache.size > MAX_CACHE_ENTRIES) {
    responseCache.delete(responseCache.keys().next().value);
  }
}

let upstreamQueue = Promise.resolve();
let lastUpstreamRequestAt = 0;

class MapProviderError extends Error {
  constructor(message, statusCode = 503) {
    super(message);
    this.name = "MapProviderError";
    this.statusCode = statusCode;
    this.publicMessage = message;
  }
}

async function readMapProviderJson(response) {
  if (!response.ok) {
    const limited = response.status === 403 || response.status === 429 || response.status === 629;
    throw new MapProviderError(
      limited
        ? "The map provider is temporarily limiting requests from this server. Please try again later."
        : `The map provider is temporarily unavailable (HTTP ${response.status}). Please try again later.`,
      limited ? 503 : 502,
    );
  }

  const contentType = response.headers.get("content-type") || "";
  const body = await response.text();
  if (!contentType.includes("application/json") && !contentType.includes("+json")) {
    throw new MapProviderError(
      "The map provider returned an HTML error page instead of place data. It may be temporarily blocking this server; please try again later.",
    );
  }

  try {
    return JSON.parse(body);
  } catch {
    throw new MapProviderError("The map provider returned invalid place data. Please try again later.");
  }
}

function withMapProviderRateLimit(url, options = {}) {
  const request = upstreamQueue.then(async () => {
    const delay = Math.max(0, 1100 - (Date.now() - lastUpstreamRequestAt));
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    lastUpstreamRequestAt = Date.now();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(url, {
        ...options,
        headers: {
          ...options.headers,
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        signal: controller.signal,
      });
      return await readMapProviderJson(response);
    } finally {
      clearTimeout(timeout);
    }
  });
  upstreamQueue = request.catch(() => undefined);
  return request;
}

function boundedText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function validCoordinates(url) {
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

function distanceKm(start, end) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latDelta = radians(end.lat - start.lat);
  const lonDelta = radians(end.lon - start.lon);
  const arc = Math.sin(latDelta / 2) ** 2
    + Math.cos(radians(start.lat)) * Math.cos(radians(end.lat)) * Math.sin(lonDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(arc), Math.sqrt(1 - arc));
}

function isPoliceStation(place) {
  const stationName = /\b(?:police station|police post|police chowki|police outpost|police thana|thana|kotwali|p\.?s\.?)\b|थाना|चौकी|कोतवाली/i.test(place.name);
  const notStation = /\b(?:transit camp|headquarters|residential complex|assistance booth|control room)\b/i.test(place.name);
  return stationName && !notStation;
}

function overpassQuery(location, radiusMeters, kind) {
  const placeTypes = kind === "hospital"
    ? ["amenity", "healthcare"].map((tag) => {
      const statements = ["node", "way", "relation"].map((element) => {
        return `${element}["${tag}"="hospital"](around:${radiusMeters},${location.lat},${location.lon});`;
      });
      return statements.join("");
    })
    : ["node", "way", "relation"].map((element) => {
      return `${element}["amenity"="police"](around:${radiusMeters},${location.lat},${location.lon});`;
    });
  return `[out:json][timeout:20];(${placeTypes.join("")});out center tags;`;
}

function mapOverpassPlace(element, location, kind) {
  const tags = element.tags || {};
  const coords = element.center || element;
  const lat = Number(coords.lat);
  const lon = Number(coords.lon);
  const address = tags["addr:full"] || [
    tags["addr:street"],
    tags["addr:suburb"],
    tags["addr:city"] || tags["addr:town"] || tags["addr:village"],
  ].filter(Boolean).join(", ");
  return {
    id: `${element.type}/${element.id}`,
    name: boundedText(tags.name || "", 180),
    address: boundedText(address || "Address not listed", 300),
    phone: boundedText(tags["contact:phone"] || tags.phone || tags["contact:mobile"] || tags.mobile || "", 60),
    lat,
    lon,
    distanceKm: distanceKm(location, { lat, lon }),
    kind,
    sourceUrl: `https://www.openstreetmap.org/${element.type}/${element.id}`,
  };
}

async function fetchNearbyFromOverpass(location, radiusMeters, kind) {
  const body = new URLSearchParams({ data: overpassQuery(location, radiusMeters, kind) }).toString();
  let lastError;

  for (const endpoint of OVERPASS_URLS) {
    try {
      const results = await withMapProviderRateLimit(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body,
      });
      if (!Array.isArray(results.elements)) {
        throw new MapProviderError("The map provider returned invalid nearby-place data.");
      }

      const deduplicated = new Map();
      results.elements.forEach((element) => {
        const place = mapOverpassPlace(element, location, kind);
        if (!Number.isFinite(place.lat) || !Number.isFinite(place.lon) || place.distanceKm > radiusMeters / 1000) return;
        if (!place.name || (kind === "police" && !isPoliceStation(place))) return;
        deduplicated.set(place.id, place);
      });
      return [...deduplicated.values()].sort((first, second) => first.distanceKm - second.distanceKm);
    } catch (error) {
      lastError = error;
      console.warn(`[map] Overpass endpoint unavailable; trying next endpoint: ${error.message}`);
    }
  }

  if (lastError instanceof MapProviderError) throw lastError;
  if (lastError?.name === "AbortError") {
    throw new MapProviderError("All nearby-place services timed out. Please try again later.", 504);
  }
  throw new MapProviderError("All nearby-place services are temporarily unavailable. Please try again later.");
}

async function getNearbyPlaces(location, radiusMeters, kind) {
  const key = `places:${kind}:${radiusMeters}:${location.lat.toFixed(4)}:${location.lon.toFixed(4)}`;
  const cachedResults = cached(key);
  if (cachedResults) return cachedResults;

  const places = await fetchNearbyFromOverpass(location, radiusMeters, kind);
  cache(key, places);
  return places;
}

async function searchPhoton(query) {
  const providerUrl = new URL(PHOTON_URL);
  providerUrl.search = new URLSearchParams({ q: query, limit: "5", lang: "en" }).toString();
  const payload = await withMapProviderRateLimit(providerUrl.toString());
  if (!Array.isArray(payload.features)) {
    throw new MapProviderError("The alternate place-search service returned invalid data.");
  }
  return payload.features.flatMap((feature) => {
    const coordinates = feature.geometry?.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) return [];
    const properties = feature.properties || {};
    const countryCode = String(properties.countrycode || "").toLowerCase();
    if (countryCode && countryCode !== "in") return [];
    const displayName = [
      properties.name,
      properties.street,
      properties.city || properties.town || properties.village,
      properties.state,
      properties.postcode,
      properties.country,
    ].filter(Boolean).join(", ");
    const lat = Number(coordinates[1]);
    const lon = Number(coordinates[0]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    return [{
      lat,
      lon,
      displayName: boundedText(displayName, 300),
      address: {
        neighbourhood: properties.district,
        city: properties.city || properties.town || properties.village,
        state: properties.state,
        postcode: properties.postcode,
      },
    }];
  }).slice(0, 1);
}

async function searchNominatim(query) {
  const providerUrl = new URL(PUBLIC_NOMINATIM);
  providerUrl.search = new URLSearchParams({
    q: query,
    format: "jsonv2",
    addressdetails: "1",
    countrycodes: "in",
    limit: "1",
  }).toString();
  const results = await withMapProviderRateLimit(providerUrl.toString());
  if (!Array.isArray(results)) {
    throw new MapProviderError("The backup place-search service returned invalid data.");
  }
  return results.slice(0, 1).map((result) => ({
    lat: Number(result.lat),
    lon: Number(result.lon),
    displayName: boundedText(result.display_name, 300),
    address: result.address || {},
  }));
}

async function searchArea(query) {
  const key = `geocode:${query.toLocaleLowerCase("en")}`;
  const cachedResults = cached(key);
  if (cachedResults) return cachedResults;

  try {
    const photonResults = await searchPhoton(query);
    if (photonResults.length) {
      cache(key, photonResults, 60 * 60 * 1000);
      return photonResults;
    }
  } catch (error) {
    console.warn(`[map] Photon unavailable; trying Nominatim: ${error.message}`);
  }

  const nominatimResults = await searchNominatim(query);
  cache(key, nominatimResults, 60 * 60 * 1000);
  return nominatimResults;
}

async function readJsonBody(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new Error("Request body is too large.");
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

function isAuthorizedAdmin(request) {
  const token = process.env.ADMIN_API_TOKEN;
  if (!token) return false;
  const authorization = request.headers.authorization || "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expectedBuffer = Buffer.from(token);
  const suppliedBuffer = Buffer.from(supplied);
  return suppliedBuffer.length === expectedBuffer.length
    && timingSafeEqual(suppliedBuffer, expectedBuffer);
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/health") {
    return sendJson(response, 200, { status: "ok", database: "sqlite", mapProvider: "OpenStreetMap Overpass and Photon" });
  }

  if (request.method === "GET" && url.pathname === "/api/helplines") {
    const rows = database.prepare("SELECT * FROM helplines ORDER BY category, name").all();
    const q = boundedText(url.searchParams.get("q"), 100).toLocaleLowerCase("en");
    const category = boundedText(url.searchParams.get("category"), 30);
    if (category && category !== "all" && !ALLOWED_CATEGORIES.has(category)) {
      return sendError(response, 400, "Unsupported helpline category.");
    }
    const helplines = rows.map(helplineFromRow).filter((item) => {
      if (category && category !== "all" && item.category !== category) return false;
      if (!q) return true;
      const searchText = `${item.name} ${item.number} ${item.categoryLabel} ${item.availability} ${item.coverage} ${item.keywords}`
        .toLocaleLowerCase("en");
      return searchText.includes(q);
    });
    return sendJson(response, 200, { helplines });
  }

  if (request.method === "GET" && url.pathname === "/api/geocode") {
    const query = boundedText(url.searchParams.get("q"), 120);
    if (query.length < 2) return sendError(response, 400, "Enter at least two characters to search for a place.");
    const results = await searchArea(query);
    return sendJson(response, 200, { results });
  }

  if (request.method === "GET" && url.pathname === "/api/places") {
    const location = validCoordinates(url);
    const radiusMeters = Number(url.searchParams.get("radius"));
    const kind = url.searchParams.get("kind");
    if (!location) return sendError(response, 400, "Valid latitude and longitude are required.");
    if (![2000, 5000, 10000].includes(radiusMeters)) return sendError(response, 400, "Radius must be 2000, 5000, or 10000 meters.");
    if (kind !== "hospital" && kind !== "police") return sendError(response, 400, "Kind must be hospital or police.");
    const places = await getNearbyPlaces(location, radiusMeters, kind);
    return sendJson(response, 200, { places, source: "OpenStreetMap contributors" });
  }

  if (url.pathname.startsWith("/api/admin/")) {
    if (!process.env.ADMIN_API_TOKEN) return sendError(response, 503, "Administrative updates are disabled until ADMIN_API_TOKEN is configured.");
    if (!isAuthorizedAdmin(request)) return sendError(response, 401, "Valid bearer token required.");
    if (request.method !== "PUT" || url.pathname !== "/api/admin/helplines") {
      return sendError(response, 404, "Admin endpoint not found.");
    }
    const item = await readJsonBody(request);
    const validationError = validateHelpline(item);
    if (validationError) return sendError(response, 400, validationError);
    const id = boundedText(item.id, 120) || stableSeedId(item);
    saveHelpline(item, id);
    responseCache.clear();
    const row = database.prepare("SELECT * FROM helplines WHERE id = ?").get(id);
    return sendJson(response, 200, { helpline: helplineFromRow(row) });
  }

  return sendError(response, 404, "API route not found.");
}

function sendStaticFile(request, response, pathname) {
  const target = PUBLIC_FILES.get(pathname);
  if (!target) return false;
  const filePath = path.join(ROOT, target[0]);
  response.writeHead(200, {
    "Content-Type": target[1],
    "Cache-Control": "no-cache",
  });
  if (request.method === "HEAD") {
    response.end();
  } else {
    createReadStream(filePath).pipe(response);
  }
  return true;
}

const server = createServer(async (request, response) => {
  applySecurityHeaders(response);
  if (!enforceRequestRate(request, response)) return;

  let url;
  try {
    url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  } catch {
    return sendError(response, 400, "Invalid request URL.");
  }

  if (url.pathname.startsWith("/api/")) {
    try {
      await handleApi(request, response, url);
    } catch (error) {
      const message = error.publicMessage || (error.name === "AbortError"
        ? "The map service took too long to respond. Please retry."
        : "The request could not be completed. Please retry.");
      const statusCode = error.statusCode
        || (error.name === "AbortError" ? 504 : error.message.includes("too large") ? 413 : 500);
      console.error(`[api] ${request.method} ${url.pathname}:`, error.message);
      if (!response.headersSent) sendError(response, statusCode, message);
      else response.destroy(error);
    }
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    return sendError(response, 405, "Method not allowed.");
  }
  if (!sendStaticFile(request, response, url.pathname)) sendError(response, 404, "Page not found.");
});

server.listen(PORT, HOST, () => {
  console.log(`Raksha Connect is listening on http://${HOST}:${PORT}`);
  console.log(`SQLite database: ${DATABASE_PATH}`);
});

function shutdown() {
  server.close(() => {
    database.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
