import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ADMIN_TOKEN = "test-only-local-admin-token";
let baseUrl;
let dataDirectory;
let child;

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
  dataDirectory = await mkdtemp(path.join(os.tmpdir(), "sahara-test-"));
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      ADMIN_API_TOKEN: ADMIN_TOKEN,
      DATA_DIR: dataDirectory,
      HOST: "127.0.0.1",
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
