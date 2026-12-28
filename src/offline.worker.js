import { loadValhalla } from "@adret-maps/valhalla-wasm";
import wasmUrl from "@adret-maps/valhalla-wasm/valhalla.wasm?url";
import {
  openPackDirectory, listPacks, packKey, validatePlaces, searchPlaces,
  readTarIndex, validCoordinates, routeResult
} from "./offline-data.js";

let router;
let graphBuild;
const sources = new Map();
let searchCache;

async function packs() {
  const directory = await openPackDirectory();
  const installed = await listPacks(directory);
  if (!installed.length) throw new Error("Download a regional pack first.");
  const broken = installed.find(pack => pack.problem);
  if (broken) throw new Error(broken.problem);
  if (new Set(installed.map(pack => pack.build)).size !== 1) {
    throw new Error("Regional packs are from different updates. Remove older packs and download matching versions.");
  }
  return { directory, installed };
}

async function search(query, center) {
  const { directory, installed } = await packs();
  const results = new Map();
  for (const pack of installed) {
    const key = packKey(pack);
    if (searchCache?.key !== key) {
      const region = await directory.getDirectoryHandle(key);
      const file = await region.getFileHandle("search.json");
      searchCache = { key, places: validatePlaces(JSON.parse(await (await file.getFile()).text())) };
    }
    for (const place of searchPlaces(searchCache.places, query, center)) results.set(place.id, place);
  }
  return [...results.values()].sort((a, b) => a.rank - b.rank || a.distance - b.distance).slice(0, 20);
}

async function openSources() {
  const { directory, installed } = await packs();
  if (graphBuild && graphBuild !== installed[0].build) {
    throw new Error("Routing data changed. Close and reopen the app.");
  }
  graphBuild = installed[0].build;
  for (const pack of installed) {
    const key = packKey(pack);
    if (sources.has(key)) continue;
    const region = await directory.getDirectoryHandle(key);
    const file = await region.getFileHandle("routing.tar");
    const handle = await file.createSyncAccessHandle();
    try {
      const read = (buffer, at) => handle.read(buffer, { at });
      sources.set(key, { handle, index: readTarIndex(read, handle.getSize()) });
    } catch (error) {
      handle.close();
      throw error;
    }
  }
  return installed;
}

async function route(start, end, mode) {
  if (!validCoordinates(start) || !validCoordinates(end) || !["auto", "pedestrian"].includes(mode)) {
    throw new Error("Choose a valid origin, destination and travel mode.");
  }
  const installed = await openSources();
  for (const coords of [start, end]) {
    if (!installed.some(pack => coords[0] >= pack.bounds[0] && coords[0] <= pack.bounds[2] &&
        coords[1] >= pack.bounds[1] && coords[1] <= pack.bounds[3])) {
      throw new Error("A route endpoint is outside your downloaded regions. Download its regional pack.");
    }
  }
  if (!router) {
    router = await loadValhalla({
      wasmUrl,
      tiles: {
        get(path) {
          for (const { handle, index } of sources.values()) {
            const tile = index.get(path);
            if (!tile) continue;
            const bytes = new Uint8Array(tile.length);
            if (handle.read(bytes, { at: tile.offset }) !== tile.length) {
              throw new Error("Saved routing data is incomplete.");
            }
            return bytes;
          }
          return undefined;
        }
      },
      config: { mjolnir: { max_cache_size: 32 * 1024 * 1024 } }
    });
  }
  router.reset();
  try {
    return routeResult(router.route({
      locations: [{ lon: start[0], lat: start[1] }, { lon: end[0], lat: end[1] }],
      costing: mode,
      directions_options: { units: "kilometers", language: "en-US" }
    }));
  } catch (error) {
    throw new Error(`No offline route: ${error.message}. Download all regions along the route; some roads or paths may be inaccessible.`);
  }
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const result = data.action === "search" ? await search(data.query, data.center)
        : data.action === "route" ? await route(data.start, data.end, data.mode)
        : data.action === "validate" ? (await openSources(), true)
        : data.action === "close" ? (() => {
          for (const { handle } of sources.values()) handle.close();
          sources.clear();
          return true;
        })()
        : (() => { throw new Error("Unknown offline request."); })();
      self.postMessage({ id: data.id, result });
    } catch (error) {
      console.error(error);
      self.postMessage({ id: data.id, error: error.message });
    }
  });
};
