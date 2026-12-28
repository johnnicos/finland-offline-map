import {
  openPackDirectory, listPacks, packKey, savePack, validateCatalog
} from "./offline-data.js";
import maplibregl from "maplibre-gl";

export function initOfflineFeatures(map, locate) {
  const panel = document.querySelector("#features");
  const notice = document.querySelector("#feature-status");
  const regionSelect = document.querySelector("#region");
  const download = document.querySelector("#download-region");
  const remove = document.querySelector("#remove-region");
  const query = document.querySelector("#search");
  const results = document.querySelector("#search-results");
  const routeButton = document.querySelector("#get-route");
  const instructions = document.querySelector("#instructions");
  const summary = document.querySelector("#route-summary");
  const originLabel = document.querySelector("#origin");
  const destinationLabel = document.querySelector("#destination");
  const mode = document.querySelector("#travel-mode");
  const clear = document.querySelector("#clear-route");
  const gps = document.querySelector("#route-location");
  const configuredBase = import.meta.env.VITE_PACK_BASE_URL;
  const base = configuredBase ? `${configuredBase.replace(/\/+$/, "")}/` : null;
  let directory;
  let installed = [];
  let catalogPacks = [];
  let available = [];
  let worker;
  let requestId = 0;
  let searchGeneration = 0;
  let timer;
  let origin;
  let destination;
  let busy = false;
  let originMarker;
  let destinationMarker;
  const pending = new Map();
  panel.hidden = false;

  function message(text) {
    notice.textContent = text;
  }

  function fail(error) {
    console.error(error);
    message(error.message);
  }

  async function stopWorker() {
    if (!worker) return;
    const current = worker;
    try {
      await call("close", {});
    } finally {
      current.terminate();
      worker = undefined;
      for (const { reject } of pending.values()) reject(new Error("Offline data changed. Try again."));
      pending.clear();
    }
  }

  function call(action, data) {
    if (!worker) {
      worker = new Worker(new URL("./offline.worker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data: reply }) => {
        const request = pending.get(reply.id);
        if (!request) return;
        pending.delete(reply.id);
        if (reply.error) request.reject(new Error(reply.error));
        else request.resolve(reply.result);
      };
      worker.onerror = event => {
        const error = new Error(`Offline engine failed: ${event.message || "Update your browser and try again."}`);
        for (const { reject } of pending.values()) reject(error);
        pending.clear();
        worker.terminate();
        worker = undefined;
        fail(error);
      };
    }
    return new Promise((resolve, reject) => {
      const id = ++requestId;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, action, ...data });
    });
  }

  function selectedPack() {
    return available.find(pack => packKey(pack) === regionSelect.value);
  }

  function updateControls() {
    const selected = selectedPack();
    const saved = selected && installed.some(pack => packKey(pack) === packKey(selected));
    const ready = installed.length > 0 && !installed.some(pack => pack.problem);
    download.disabled = busy || !base || !selected || saved;
    remove.disabled = busy || !saved;
    regionSelect.disabled = busy || !available.length;
    query.disabled = busy || !ready;
    for (const button of results.querySelectorAll("button")) button.disabled = busy;
    gps.disabled = busy || !ready;
    routeButton.disabled = busy || !ready || !origin || !destination;
    mode.disabled = busy;
    clear.disabled = busy;
  }

  function renderRegions() {
    const previous = regionSelect.value;
    regionSelect.replaceChildren();
    const packs = new Map(catalogPacks.map(pack => [packKey(pack), pack]));
    for (const pack of installed) packs.set(packKey(pack), pack);
    available = [...packs.values()];
    for (const pack of available) {
      const saved = installed.some(item => packKey(item) === packKey(pack));
      const option = document.createElement("option");
      option.value = packKey(pack);
      option.textContent = `${pack.name} — ${Math.ceil((pack.searchBytes + pack.routingBytes) / 1024 / 1024)} MB${pack.problem ? " (incomplete)" : saved ? " (saved)" : ""}`;
      regionSelect.append(option);
    }
    if (available.some(pack => packKey(pack) === previous)) regionSelect.value = previous;
    updateControls();
  }

  async function refresh() {
    installed = await listPacks(directory);
    renderRegions();
  }

  async function loadCatalog() {
    const broken = installed.find(pack => pack.problem);
    if (broken) {
      fail(new Error(broken.problem));
      return;
    }
    if (!base) {
      message(installed.length ? "Search and directions use your saved regions."
        : "Regional packs are not published yet. The map still works offline.");
      return;
    }
    const url = `${base}catalog.json`;
    const cache = await caches.open("finland-pack-catalog-v1");
    if (navigator.onLine) {
      try {
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(`Could not load regional packs (${response.status}).`);
        const catalog = validateCatalog(await response.clone().json());
        await cache.put(url, response);
        catalogPacks = catalog.packs;
        renderRegions();
        message(installed.length ? "Search and directions are ready offline."
          : "Download regions for offline place/address search and driving/walking routes.");
        return;
      } catch (error) {
        console.error("Could not refresh regional catalogue:", error);
        const saved = await cache.match(url);
        if (!saved) throw error;
        catalogPacks = validateCatalog(await saved.json()).packs;
        renderRegions();
        message("Could not refresh regional packs. Using the saved catalogue and downloaded regions.");
        return;
      }
    }
    const saved = await cache.match(url);
    if (saved) catalogPacks = validateCatalog(await saved.json()).packs;
    renderRegions();
    message(installed.length ? "Search and directions are ready offline."
      : "Connect to Wi-Fi to download regional packs.");
  }

  regionSelect.addEventListener("change", updateControls);
  download.addEventListener("click", async () => {
    const pack = selectedPack();
    if (!pack || !base) return;
    busy = true;
    ++searchGeneration;
    results.replaceChildren();
    updateControls();
    try {
      await stopWorker();
      if (installed.some(saved => saved.build !== pack.build)) {
        throw new Error("Remove packs from older updates before downloading this version. All regions must use the same routing graph.");
      }
      const estimate = await navigator.storage.estimate();
      const required = pack.searchBytes + pack.routingBytes;
      if (Number.isFinite(estimate.quota) && Number.isFinite(estimate.usage) &&
          estimate.quota - estimate.usage < required) {
        throw new Error("Not enough browser storage for this region. Free some space and try again.");
      }
      if (navigator.storage.persist) await navigator.storage.persist();
      await savePack(directory, pack, base, (received, total) =>
        message(`Saving ${pack.name}: ${Math.floor(received / total * 100)}%. Keep this app open.`));
      try {
        await call("validate", {});
      } catch (error) {
        await stopWorker();
        await directory.removeEntry(packKey(pack), { recursive: true });
        throw error;
      }
      await refresh();
      message(`${pack.name} saved. Search and directions work without internet.`);
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      updateControls();
    }
  });
  remove.addEventListener("click", async () => {
    const pack = selectedPack();
    if (!pack) return;
    busy = true;
    ++searchGeneration;
    results.replaceChildren();
    updateControls();
    try {
      await stopWorker();
      await directory.removeEntry(packKey(pack), { recursive: true });
      await refresh();
      resetRoute();
      message(`${pack.name} removed. The base map is unchanged.`);
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      updateControls();
    }
  });

  function resetRoute() {
    if (map.getSource("offline-route")) {
      map.getSource("offline-route").setData({ type: "FeatureCollection", features: [] });
    }
    instructions.replaceChildren();
    summary.textContent = "";
  }

  function setPoint(place, asOrigin) {
    resetRoute();
    if (asOrigin) {
      origin = place.coords;
      originLabel.textContent = place.label;
      originMarker?.remove();
      originMarker = new maplibregl.Marker({ color: "#277341" }).setLngLat(origin).addTo(map);
    } else {
      destination = place.coords;
      destinationLabel.textContent = place.label;
      destinationMarker?.remove();
      destinationMarker = new maplibregl.Marker({ color: "#a33131" }).setLngLat(destination).addTo(map);
    }
    updateControls();
  }

  async function runSearch(generation) {
    if (busy || !installed.length) return;
    const text = query.value.trim();
    results.replaceChildren();
    if (text.length < 2) return;
    try {
      const found = await call("search", { query: text, center: map.getCenter().toArray() });
      if (generation !== searchGeneration) return;
      for (const place of found) {
        const item = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = place.label;
        item.append(label);
        for (const [text, asOrigin] of [["To here", false], ["From here", true]]) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = text;
          button.addEventListener("click", () => {
            setPoint(place, asOrigin);
            map.flyTo({ center: place.coords, zoom: 14 });
            message(asOrigin ? "Origin selected." : "Destination selected. Choose an origin or use your location.");
          });
          item.append(button);
        }
        results.append(item);
      }
      message(found.length ? `${found.length} results in downloaded regions.`
        : "No results in downloaded regions. Try a shorter name, Finnish/Swedish name, or download another region.");
    } catch (error) {
      if (generation === searchGeneration) fail(error);
    }
  }

  query.addEventListener("input", () => {
    clearTimeout(timer);
    const generation = ++searchGeneration;
    timer = setTimeout(() => runSearch(generation), 250);
  });
  document.querySelector("#search-form").addEventListener("submit", event => {
    event.preventDefault();
    clearTimeout(timer);
    runSearch(++searchGeneration);
  });
  gps.addEventListener("click", async () => {
    ++searchGeneration;
    busy = true;
    updateControls();
    message("Finding your location…");
    try {
      setPoint({ coords: await locate(), label: "My location" }, true);
      message("Your location is the route origin.");
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      updateControls();
    }
  });
  mode.addEventListener("change", resetRoute);
  routeButton.addEventListener("click", async () => {
    if (!origin || !destination) return;
    ++searchGeneration;
    busy = true;
    resetRoute();
    updateControls();
    message("Calculating an offline route…");
    try {
      const route = await call("route", { start: origin, end: destination, mode: mode.value });
      if (!map.isStyleLoaded()) await new Promise(resolve => map.once("idle", resolve));
      const data = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: route.coordinates } };
      if (map.getSource("offline-route")) map.getSource("offline-route").setData(data);
      else {
        map.addSource("offline-route", { type: "geojson", data });
        map.addLayer({
          id: "offline-route", type: "line", source: "offline-route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#12618b", "line-width": 5 }
        });
      }
      const bounds = route.coordinates.reduce((box, coords) => [
        Math.min(box[0], coords[0]), Math.min(box[1], coords[1]),
        Math.max(box[2], coords[0]), Math.max(box[3], coords[1])
      ], [180, 90, -180, -90]);
      map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { padding: 45, maxZoom: 15 });
      summary.textContent = `${route.distance.toFixed(1)} km · ${Math.ceil(route.time / 60)} min · ${mode.value === "auto" ? "Driving" : "Walking"}`;
      for (const step of route.instructions) {
        const item = document.createElement("li");
        item.textContent = `${step.text} (${Math.round(step.distance * 1000)} m)`;
        instructions.append(item);
      }
      message("Offline route ready. This is a route plan, not live navigation; obey signs and check road/path access.");
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      updateControls();
    }
  });
  clear.addEventListener("click", () => {
    origin = undefined;
    destination = undefined;
    originMarker?.remove();
    destinationMarker?.remove();
    originLabel.textContent = "Choose a search result or use your location";
    destinationLabel.textContent = "Choose a search result";
    resetRoute();
    updateControls();
  });
  updateControls();
  (async () => {
    directory = await openPackDirectory();
    await refresh();
    await loadCatalog();
  })().catch(fail);
}
