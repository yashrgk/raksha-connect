import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ADMIN_TOKEN = "test-only-local-admin-token";
let baseUrl;
let mapProviderUrl;
let dataDirectory;
let child;
let mapProvider;
let overpassPrimaryStatus = 629;
let overpassFallbackMode = "json";
let photonMode = "json";

async function reservePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Test server exited with ${child.exitCode}.`);
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("Test server did not start within 10 seconds.");
}

before(async () => {
  const port = await reservePort();
  mapProvider = createHttpServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/overpass-primary") {
      response.writeHead(overpassPrimaryStatus, { "Content-Type": "text/html; charset=utf-8" });
      response.end("<!doctype html><html><body>Provider is rate limiting</body></html>");
      return;
    }

    if (url.pathname === "/overpass-fallback") {
      if (overpassFallbackMode === "html") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end("<!doctype html><html><body>Unexpected HTML error page</body></html>");
        return;
      }
      let requestBody = "";
      request.on("data", (chunk) => { requestBody += chunk; });
      request.on("end", () => {
        const query = new URLSearchParams(requestBody).get("data") || "";
        const isPolice = query.includes('"amenity"="police"');
        response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({
          elements: [{
            type: "node",
            id: isPolice ? 22 : 11,
            lat: 28.6318,
            lon: 77.2194,
            tags: {
              name: isPolice ? "Test Police Station" : "Test Hospital",
              amenity: isPolice ? "police" : "hospital",
              phone: "+91-12345",
              "addr:city": "Delhi",
            },
          }],
        }));
      });
      return;
    }

    if (url.pathname === "/photon") {
      if (photonMode === "html") {
        response.writeHead(629, { "Content-Type": "text/html; charset=utf-8" });
        response.end("<!doctype html><html><body>Provider is rate limiting</body></html>");
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({
        type: "FeatureCollection",
        features: [{
          geometry: { type: "Point", coordinates: [77.2194, 28.6318] },
          properties: { name: "Test Area", city: "Delhi", state: "Delhi", countrycode: "IN" },
        }],
      }));
      return;
    }

    if (url.pathname === "/search") {
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify([{
        lat: "28.6318",
        lon: "77.2194",
        display_name: "Test Area, Delhi, India",
        address: { city: "Delhi", state: "Delhi" },
      }]));
      return;
    }

    response.writeHead(404);
    response.end();
  });
  mapProvider.listen(0, "127.0.0.1");
  await once(mapProvider, "listening");
  mapProviderUrl = `http://127.0.0.1:${mapProvider.address().port}`;
  dataDirectory = await mkdtemp(path.join(os.tmpdir(), "sahara-test-"));
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      ADMIN_API_TOKEN: ADMIN_TOKEN,
      DATA_DIR: dataDirectory,
      HOST: "127.0.0.1",
      NOMINATIM_URL: `${mapProviderUrl}/search`,
      OVERPASS_URLS: `${mapProviderUrl}/overpass-primary,${mapProviderUrl}/overpass-fallback`,
      PHOTON_URL: `${mapProviderUrl}/photon`,
      PORT: String(port),
      NOMINATIM_CONTACT: "test@example.invalid",
    },
    stdio: "ignore",
  });
  await waitForServer(baseUrl);
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await once(child, "exit");
  }
  if (mapProvider?.listening) {
    await new Promise((resolve, reject) => mapProvider.close((error) => error ? reject(error) : resolve()));
  }
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true });
});

test("health and static application are served by the same origin", async () => {
  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, "ok");

  const page = await fetch(baseUrl);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(await page.text(), /Raksha Connect/);
});

test("helplines are persisted and category filters are applied by the API", async () => {
  const allResponse = await fetch(`${baseUrl}/api/helplines`);
  const all = await allResponse.json();
  assert.equal(all.helplines.length, 14);
  assert.ok(all.helplines.some((item) => item.number === "112"));

  const cyberResponse = await fetch(`${baseUrl}/api/helplines?category=cyber`);
  const cyber = await cyberResponse.json();
  assert.ok(cyber.helplines.length > 0);
  assert.ok(cyber.helplines.every((item) => item.category === "cyber"));

  const invalid = await fetch(`${baseUrl}/api/helplines?category=not-a-category`);
  assert.equal(invalid.status, 400);
});

test("nearby search validates coordinates and radius before calling a provider", async () => {
  const invalidRadius = await fetch(`${baseUrl}/api/places?lat=28.6&lon=77.2&radius=1234&kind=hospital`);
  assert.equal(invalidRadius.status, 400);

  const invalidCoordinates = await fetch(`${baseUrl}/api/places?lat=120&lon=77.2&radius=5000&kind=hospital`);
  assert.equal(invalidCoordinates.status, 400);

  const invalidKind = await fetch(`${baseUrl}/api/places?lat=28.6&lon=77.2&radius=5000&kind=school`);
  assert.equal(invalidKind.status, 400);
});

test("nearby search returns places and converts HTML provider errors into readable JSON", async () => {
  overpassPrimaryStatus = 629;
  overpassFallbackMode = "json";
  const successful = await fetch(`${baseUrl}/api/places?lat=28.6318&lon=77.2194&radius=5000&kind=hospital`);
  assert.equal(successful.status, 200);
  const places = await successful.json();
  assert.equal(places.places.length, 1);
  assert.equal(places.places[0].name, "Test Hospital");
  assert.equal(places.places[0].phone, "+91-12345");

  const policeResponse = await fetch(`${baseUrl}/api/places?lat=28.6318&lon=77.2194&radius=5000&kind=police`);
  assert.equal(policeResponse.status, 200);
  const policePlaces = await policeResponse.json();
  assert.equal(policePlaces.places.length, 1);
  assert.equal(policePlaces.places[0].name, "Test Police Station");

  overpassFallbackMode = "html";
  const blocked = await fetch(`${baseUrl}/api/places?lat=28.635&lon=77.225&radius=5000&kind=hospital`);
  assert.equal(blocked.status, 503);
  assert.match(blocked.headers.get("content-type"), /application\/json/);
  const error = await blocked.json();
  assert.match(error.error, /HTML error page/);
});

test("manual location search falls back to Nominatim when Photon returns HTTP 629", async () => {
  photonMode = "html";
  const response = await fetch(`${baseUrl}/api/geocode?q=Fallback%20Area`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.results[0].displayName, "Test Area, Delhi, India");
  photonMode = "json";
});

test("admin upserts require a token and persist validated helplines", async () => {
  const existing = (await (await fetch(`${baseUrl}/api/helplines`)).json()).helplines[0];
  const unauthenticated = await fetch(`${baseUrl}/api/admin/helplines`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(existing),
  });
  assert.equal(unauthenticated.status, 401);

  const invalid = await fetch(`${baseUrl}/api/admin/helplines`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...existing, sourceUrl: "javascript:alert(1)" }),
  });
  assert.equal(invalid.status, 400);

  const updated = {
    ...existing,
    id: "test-admin-upsert",
    name: "Test-only directory record",
    number: "12345",
  };
  const saved = await fetch(`${baseUrl}/api/admin/helplines`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(updated),
  });
  assert.equal(saved.status, 200);
  const data = await (await fetch(`${baseUrl}/api/helplines?q=Test-only%20directory%20record`)).json();
  assert.equal(data.helplines.length, 1);
  assert.equal(data.helplines[0].number, "12345");
});
