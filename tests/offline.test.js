import assert from "node:assert/strict";
import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright-core";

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
  ".zip": "application/zip"
};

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

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (!url.pathname.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    const relative = decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html";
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
    await context.setOffline(true);
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Map saved"));
    await page.waitForSelector(".maplibregl-canvas");
    await page.waitForTimeout(3000);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
}
