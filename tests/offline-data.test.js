import assert from "node:assert/strict";
import { test } from "node:test";
import { loadValhalla } from "@adret-maps/valhalla-wasm";
import {
  validateCatalog, validatePack, validatePlaces, searchPlaces, readTarIndex,
  decodePolyline, routeResult, savePack
} from "../src/offline-data.js";
import { places, tarArchive } from "./pack-fixtures.js";

const pack = {
  id: "south", name: "Southern Finland", build: "test-1", engine: "3.9.0",
  bounds: [24, 59, 28, 62], searchBytes: 100, routingBytes: 2048
};

test("validates regional metadata, versions and place coordinates", () => {
  assert.equal(validatePack(pack), pack);
  assert.equal(validateCatalog({ version: 1, packs: [pack] }).packs.length, 1);
  for (const change of [{ id: "../south" }, { build: "../build" }, { engine: "3.8.0" },
    { searchBytes: NaN }, { routingBytes: -1 }, { bounds: [28, 62, 24, 59] }]) {
    assert.throws(() => validatePack({ ...pack, ...change }), /invalid/);
  }
  assert.throws(() => validateCatalog({ version: 1, packs: [pack, { ...pack }] }), /incompatible/);
  assert.throws(() => validateCatalog({ version: 1, packs: [pack, { ...pack, id: "north", build: "test-2" }] }), /incompatible/);
  assert.equal(validatePlaces(places), places);
  assert.throws(() => validatePlaces([{ ...places[0], coords: [200, 90] }]), /invalid/);
});

test("searches Finnish/Swedish names and addresses without accents, ranking near matches", () => {
  assert.equal(searchPlaces(places, "toolo")[0].id, "end");
  assert.equal(searchPlaces(places, "helsingfors")[0].id, "start");
  assert.equal(searchPlaces(places, "mannerheimvagen 10")[0].id, "address");
  assert.equal(searchPlaces(places, "mannerheim helsinki")[0].id, "address");
  assert.deepEqual(searchPlaces(places, "unknown place"), []);
  assert.deepEqual(searchPlaces(places, "h"), []);
  const duplicates = Array.from({ length: 30 }, (_, id) => ({
    ...places[0], id: String(id), coords: [24 + id / 100, 60]
  }));
  const results = searchPlaces(duplicates, "helsinki", [24.29, 60]);
  assert.equal(results.length, 20);
  assert.equal(results[0].id, "29");
});

test("indexes routing tar files and rejects corrupt/truncated archives", () => {
  const bytes = tarArchive([["2/000/781/229.gph", Buffer.from([1, 2, 3])]]);
  const read = (into, at) => {
    const part = bytes.subarray(at, at + into.length);
    into.set(part);
    return part.length;
  };
  assert.deepEqual(readTarIndex(read, bytes.length).get("2/000/781/229.gph"), { offset: 512, length: 3 });
  assert.throws(() => readTarIndex(read, 513), /incomplete/);
  bytes[0] = 0;
  assert.throws(() => readTarIndex(read, bytes.length), /invalid header/);
  const empty = Buffer.alloc(1024);
  assert.throws(() => readTarIndex((into, at) => {
    into.set(empty.subarray(at, at + into.length));
    return into.length;
  }, empty.length), /no routing tiles/);
});

test("decodes Valhalla precision-six geometry and validates route responses", () => {
  assert.deepEqual(decodePolyline("_izlhA~rlgdF_{geC~ywl@_kwzCn`{nI"), [
    [-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]
  ]);
  assert.throws(() => decodePolyline("_"), /invalid/);
  const result = routeResult({ trip: {
    status: 0, summary: { length: 1, time: 60 },
    legs: [{ shape: "_izlhA~rlgdF_{geC~ywl@", maneuvers: [{ instruction: "Turn left", length: 1, time: 60 }] }]
  } });
  assert.equal(result.distance, 1);
  assert.equal(result.instructions[0].text, "Turn left");
  assert.throws(() => routeResult({ trip: { status: 1 } }), /invalid route/);
});

test("real WASM engine fails explicitly when routing tiles are missing", async () => {
  const router = await loadValhalla({ tiles: { get: () => undefined } });
  for (const costing of ["auto", "pedestrian"]) {
    assert.throws(() => router.route({
      locations: [{ lon: 24.941, lat: 60.171 }, { lon: 24.921, lat: 60.182 }],
      costing
    }), /No suitable edges|No path|correlate|No data/i);
  }
});

test("regional downloads use decoded byte counts and never publish an incomplete manifest", async t => {
  const search = Buffer.from(JSON.stringify(places));
  const routing = tarArchive([["2/000/000/001.gph", Buffer.from([1, 2, 3])]]);
  const metadata = { ...pack, searchBytes: search.length, routingBytes: routing.length };
  let truncated = false;
  const files = new Map();
  const target = {
    getFileHandle: async name => ({
      getFile: async () => new Blob([files.get(name)]),
      createWritable: async () => {
        const parts = [];
        return {
          write: async bytes => parts.push(typeof bytes === "string" ? Buffer.from(bytes) : Buffer.from(bytes)),
          close: async () => files.set(name, Buffer.concat(parts)),
          abort: async () => {}
        };
      }
    })
  };
  let removed = false;
  const directory = {
    getDirectoryHandle: async () => target,
    removeEntry: async () => { removed = true; files.clear(); }
  };
  t.mock.method(globalThis, "fetch", async url => {
    assert.match(url, /test-1\/south\.(search\.json|routing\.tar)$/);
    const data = url.endsWith("search.json") ? search : truncated ? routing.subarray(0, 100) : routing;
    return new Response(data, { headers: { "content-encoding": "gzip", "content-length": "1" } });
  });
  let downloaded = 0;
  await savePack(directory, metadata, "https://example.test/packs/", bytes => { downloaded = bytes; });
  assert.equal(downloaded, search.length + routing.length);
  assert.ok(files.has("manifest.json"));
  files.clear();
  truncated = true;
  await assert.rejects(savePack(directory, metadata, "https://example.test/packs/", () => {}), /incomplete/);
  assert.equal(removed, true);
  assert.equal(files.has("manifest.json"), false);
});
