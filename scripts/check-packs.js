import assert from "node:assert/strict";
import { openSync, readSync, closeSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { loadValhalla } from "@adret-maps/valhalla-wasm";
import { validateCatalog, validatePlaces, searchPlaces, readTarIndex, routeResult } from "../src/offline-data.js";
import { places as testPlaces, tarArchive } from "../tests/pack-fixtures.js";

const directory = process.argv[2];
if (!directory) throw new Error("Usage: node scripts/check-packs.js <pack-directory>");
const catalog = validateCatalog(JSON.parse(readFileSync(path.join(directory, "catalog.json"), "utf8")));
const sources = [];
const usedTiles = new Map();
try {
  for (const pack of catalog.packs) {
    const file = path.join(directory, `${pack.id}.routing.tar`);
    assert.equal(statSync(file).size, pack.routingBytes);
    const search = path.join(directory, `${pack.id}.search.json`);
    assert.equal(statSync(search).size, pack.searchBytes);
    validatePlaces(JSON.parse(readFileSync(search, "utf8")));
    const fd = openSync(file, "r");
    const read = (bytes, at) => readSync(fd, bytes, 0, bytes.length, at);
    sources.push({ fd, index: readTarIndex(read, pack.routingBytes), read });
  }
  const places = JSON.parse(readFileSync(path.join(directory, "south.search.json"), "utf8"));
  assert.ok(searchPlaces(places, "Helsinki", [24.94, 60.17]).length);
  const router = await loadValhalla({
    tiles: {
      get(name) {
        for (const source of sources) {
          const tile = source.index.get(name);
          if (!tile) continue;
          const bytes = new Uint8Array(tile.length);
          assert.equal(source.read(bytes, tile.offset), tile.length);
          usedTiles.set(name, Buffer.from(bytes));
          return bytes;
        }
      }
    },
    config: { mjolnir: { max_cache_size: 32 * 1024 * 1024 } }
  });
  for (const costing of ["auto", "pedestrian"]) {
    const route = routeResult(router.route({
      locations: [{ lon: 24.941, lat: 60.171 }, { lon: 24.921, lat: 60.182 }],
      costing,
      directions_options: { units: "kilometers", language: "en-US" }
    }));
    assert.ok(route.distance > 0 && route.instructions.length && route.coordinates.length > 2);
    console.log(`${costing}: ${route.distance.toFixed(1)} km, ${route.instructions.length} instructions`);
  }
  const target = process.env.PACK_TEST_DIRECTORY;
  if (target) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(target, { recursive: true });
    const search = JSON.stringify(testPlaces);
    const routing = tarArchive([...usedTiles]);
    const pack = {
      id: "south", name: "Helsinki test region", bounds: [24.8, 60, 25.1, 60.3],
      build: catalog.packs[0].build, engine: "3.9.0",
      searchBytes: Buffer.byteLength(search), routingBytes: routing.length
    };
    writeFileSync(path.join(target, "manifest.json"), JSON.stringify(pack));
    writeFileSync(path.join(target, "search.json"), search);
    writeFileSync(path.join(target, "routing.tar"), routing);
  }
} finally {
  for (const source of sources) closeSync(source.fd);
}
