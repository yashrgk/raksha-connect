import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("frontend converts HTML hosting fallbacks into a clear Node service deployment message", async () => {
  const source = await readFile(path.join(ROOT, "app.js"), "utf8");
  assert.match(source, /async function readApiJson\(response\)/);
  assert.match(source, /The site returned an HTML page instead of API data/);
  assert.match(source, /run `npm start` from the project folder and open `http:\/\/localhost:3000`/);
  assert.match(source, /not Live Server or a static preview/);
  assert.match(source, /deploy it as a Node\.js Web Service/);
  assert.doesNotMatch(source, /response\.json\(\)/);
});
