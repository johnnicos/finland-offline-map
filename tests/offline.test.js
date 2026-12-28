import assert from "node:assert/strict";
import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright-core";
import { places, tarArchive } from "./pack-fixtures.js";

const root = path.resolve("dist");
const prefix = "/finland-offline-map/";
const types = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".zip": "application/zip",
  ".wasm": "application/wasm",
  ".txt": "text/plain"
};

async function regionFixture() {
  if (process.env.PACK_TEST_DIRECTORY) {
    const directory = process.env.PACK_TEST_DIRECTORY;
    return Object.fromEntries(await Promise.all(["manifest.json", "search.json", "routing.tar"].map(async name =>
      [name, await readFile(path.join(directory, name))])));
  }
  const search = Buffer.from(JSON.stringify(places));
  // A tile outside Finland tests missing graph data, never a fabricated successful route.
  const routing = tarArchive([["2/000/000/001.gph", Buffer.from([1, 2, 3])]]);
  return {
    "manifest.json": Buffer.from(JSON.stringify({
      id: "south", name: "Helsinki test region", build: "test-1", engine: "3.9.0",
      bounds: [24.8, 60, 25.1, 60.3], searchBytes: search.length, routingBytes: routing.length
    })),
    "search.json": search, "routing.tar": routing
  };
}

for (const mode of ["identity", "gzip", "truncated-gzip"]) {
test(`downloads ${mode} map data and validates it before saving`, { timeout: 90000 }, async () => {
  const chrome = [
    process.env.CHROMIUM_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].find(file => file && existsSync(file));
  assert.ok(chrome, "Set CHROMIUM_PATH to an installed Chromium or Chrome executable.");
  const fixture = await regionFixture();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (!url.pathname.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    const relative = decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html";
    if (relative.startsWith("test-packs/")) {
      const manifest = JSON.parse(fixture["manifest.json"]);
      const name = relative === "test-packs/catalog.json" ? "catalog.json"
        : relative === `test-packs/${manifest.build}/south.search.json` ? "search.json"
        : relative === `test-packs/${manifest.build}/south.routing.tar` ? "routing.tar" : null;
      const bytes = name === "catalog.json"
        ? Buffer.from(JSON.stringify({ version: 1, packs: [manifest] })) : fixture[name];
      if (!bytes) {
        res.writeHead(404).end();
        return;
      }
      const encoded = gzipSync(bytes);
      res.writeHead(200, {
        "content-type": name.endsWith(".json") ? "application/json" : "application/octet-stream",
        "content-encoding": "gzip", "content-length": encoded.length
      });
      res.end(encoded);
      return;
    }
    const file = relative === "finland-20261228.pmtiles"
      ? path.resolve("tests/fixtures/helsinki.pmtiles")
      : path.resolve(root, relative);
    if (relative !== "finland-20261228.pmtiles" && !file.startsWith(`${root}${path.sep}`)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const info = await stat(file);
      const padding = relative === "finland-20261228.pmtiles" ? 9 * 1024 * 1024 : 0;
      if (padding && mode !== "identity") {
        const archive = await readFile(file);
        const decoded = mode === "truncated-gzip"
          ? archive.subarray(0, archive.length - 1)
          : Buffer.concat([archive, Buffer.alloc(padding)]);
        const encoded = gzipSync(decoded);
        assert.notEqual(encoded.length, decoded.length);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-encoding": "gzip",
          "content-length": encoded.length
        });
        res.end(encoded);
        return;
      }
      res.writeHead(200, {
        "content-type": types[path.extname(file)] || "application/octet-stream",
        "content-length": info.size + padding
      });
      const stream = createReadStream(file);
      if (padding) {
        stream.on("end", () => res.end(Buffer.alloc(padding)));
        stream.pipe(res, { end: false });
      } else {
        stream.pipe(res);
      }
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  let browser;
  try {
    browser = await chromium.launch({ executablePath: chrome, headless: true });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", event => {
      if (event.type() === "error") errors.push(event.text());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}${prefix}`);
    await page.locator("#download").click();
    if (mode === "truncated-gzip") {
      await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Could not save the map"));
      assert.match(await page.locator("#status").textContent(), /The map download was incomplete/);
      assert.equal(await page.evaluate(async () => {
        const cache = await caches.open("finland-map-data-v2");
        return (await cache.keys()).some(request => request.url.includes("?manifest"));
      }), false);
      assert.equal(await page.locator("#download").isEnabled(), true);
      return;
    }
    await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Map saved"));
    if (mode === "gzip") {
      assert.equal(await page.locator("#progress").getAttribute("value"), null);
    }
    assert.equal(await page.evaluate(async () => {
      const cache = await caches.open("finland-map-data-v2");
      return (await cache.keys()).filter(request => request.url.includes("?chunk=")).length;
    }), 2);
    await page.waitForSelector(".maplibregl-canvas");
    await page.waitForTimeout(3000);
    if (mode === "identity") {
      await page.locator("#features summary").click();
      await page.locator("#download-region").click();
      await page.waitForFunction(() => document.querySelector("#feature-status").textContent.includes("saved. Search"));
      assert.equal(await page.locator("#download-region").isDisabled(), true);
    }
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Map saved"));
    await page.waitForSelector(".maplibregl-canvas");
    await page.waitForTimeout(3000);
    assert.deepEqual(errors, []);
    if (mode === "identity") {
      await page.locator("#features summary").click();
      await page.locator("#search").fill("helsingfors");
      await page.locator("#search-results li").filter({ hasText: "Helsinki station" }).getByRole("button", { name: "From here" }).click();
      await page.locator("#search").fill("toolo");
      await page.locator("#search-results li").filter({ hasText: "Töölö destination" }).getByRole("button", { name: "To here" }).click();
      assert.match(await page.locator("#origin").textContent(), /Helsinki station/);
      assert.match(await page.locator("#destination").textContent(), /Töölö/);
      for (const mode of ["auto", "pedestrian"]) {
        await page.locator("#travel-mode").selectOption(mode);
        await page.locator("#get-route").click();
        if (process.env.PACK_TEST_DIRECTORY) {
          await page.waitForFunction(() => document.querySelector("#feature-status").textContent.includes("Offline route ready"));
          assert.match(await page.locator("#route-summary").textContent(), /km/);
          assert.ok(await page.locator("#instructions li").count() > 0);
          assert.equal(await page.evaluate(() => document.querySelector(".maplibregl-canvas") !== null), true);
          assert.deepEqual(errors, []);
        } else {
          await page.waitForFunction(() => document.querySelector("#feature-status").textContent.includes("No offline route"));
          assert.equal(await page.locator("#route-summary").textContent(), "");
          assert.equal(await page.locator("#instructions li").count(), 0);
          assert.ok(errors.every(error => /No offline route/.test(error)), errors.join("\n"));
        }
      }
      await page.locator("#clear-route").click();
      assert.equal(await page.locator("#get-route").isDisabled(), true);
      await page.locator("#remove-region").click();
      await page.waitForFunction(() => document.querySelector("#feature-status").textContent.includes("removed"));
      assert.equal(await page.locator("#search").isDisabled(), true);
      assert.match(await page.locator("#status").textContent(), /Map saved/);
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
}
