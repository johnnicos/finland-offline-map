import maplibregl from "maplibre-gl";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { unzipSync } from "fflate";
import { PMTiles, Protocol } from "pmtiles";
import { createChunkSource } from "./chunk-source.js";
import { initOfflineFeatures } from "./features.js";
import "./style.css";

const base = import.meta.env.BASE_URL;
const mapUrl = new URL(`${base}finland-20261228.pmtiles`, location.origin).href;
const mapCache = "finland-map-data-v2";
const chunkSize = 8 * 1024 * 1024;
const manifestUrl = `${mapUrl}?manifest`;
const chunkUrl = index => `${mapUrl}?chunk=${index}`;
const status = document.querySelector("#status");
const progress = document.querySelector("#progress");
const downloadButton = document.querySelector("#download");
const locateButton = document.querySelector("#locate");
let map;
let marker;
let featuresReady = false;

function message(text) {
  status.textContent = text;
}

async function loadFonts() {
  const response = await fetch(`${base}assets/basemaps-assets.zip`);
  if (!response.ok) throw new Error(`Map fonts could not be loaded (${response.status}).`);
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()), {
    filter: file => file.name.includes("/fonts/")
  });
  maplibregl.addProtocol("offline-font", async params => {
    const path = decodeURIComponent(new URL(params.url).pathname.slice(1));
    const key = Object.keys(files).find(name => name.endsWith(`/fonts/${path}`));
    if (!key) throw new Error(`Offline font not found: ${path}`);
    const data = files[key];
    return { data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
  });
}

async function showMap(cache, manifest) {
  const archive = new PMTiles(createChunkSource(cache, manifest, chunkSize, chunkUrl));
  const header = await archive.getHeader();
  const sections = [
    [header.rootDirectoryOffset, header.rootDirectoryLength],
    [header.jsonMetadataOffset, header.jsonMetadataLength],
    [header.leafDirectoryOffset, header.leafDirectoryLength],
    [header.tileDataOffset, header.tileDataLength]
  ];
  if (sections.some(([offset, length]) =>
    !Number.isSafeInteger(offset) || offset < 0 ||
    !Number.isSafeInteger(length) || length < 0 || offset + length > manifest.size)) {
    throw new Error("The map download was incomplete.");
  }
  if (header.tileType !== 1 || header.maxZoom < 1) {
    throw new Error("The downloaded map is invalid. Delete the site data and download it again.");
  }
  const protocol = new Protocol();
  protocol.add(archive);
  maplibregl.addProtocol("pmtiles", protocol.tile);
  await loadFonts();

  map = new maplibregl.Map({
    container: "map",
    center: [25.3, 64.5],
    zoom: 4.1,
    maxZoom: 19,
    style: {
      version: 8,
      glyphs: "offline-font://fonts/{fontstack}/{range}.pbf",
      sprite: `${location.origin}${base}assets/light`,
      sources: {
        protomaps: {
          type: "vector",
          url: "pmtiles://finland",
          attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> · <a href="https://protomaps.com">Protomaps</a>'
        }
      },
      layers: layers("protomaps", namedFlavor("light"), { lang: "fi" })
    }
  });
  map.addControl(new maplibregl.NavigationControl(), "top-right");
  map.on("error", event => {
    console.error(event.error);
    message(`Map error: ${event.error?.message || "Unable to display a map resource."}`);
  });
}

function markMapReady() {
  downloadButton.hidden = true;
  locateButton.hidden = false;
  document.querySelector(".hint").hidden = true;
  message("Map saved on this device. You can use it offline.");
  if (!featuresReady) {
    featuresReady = true;
    initOfflineFeatures(map, findLocation);
  }
}

async function downloadMap() {
  downloadButton.disabled = true;
  progress.hidden = false;
  progress.removeAttribute("value");
  try {
    message("Downloading Finland. Keep this app open and connected to Wi-Fi.");
    if (navigator.storage?.persist) await navigator.storage.persist();
    const response = await fetch(mapUrl, { cache: "no-store" });
    if (!response.ok || !response.body) {
      throw new Error(`Map download failed (${response.status}).`);
    }
    // Fetch decodes compressed bodies; Content-Length describes the encoded bytes.
    const encoding = response.headers.get("content-encoding")?.trim().toLowerCase();
    const total = !encoding || encoding === "identity"
      ? Number(response.headers.get("content-length"))
      : 0;
    await caches.delete(mapCache);
    const cache = await caches.open(mapCache);
    let received = 0;
    let chunkIndex = 0;
    let chunkBytes = 0;
    let parts = [];
    const reader = response.body.getReader();
    async function saveChunk() {
      await cache.put(chunkUrl(chunkIndex), new Response(new Blob(parts)));
      chunkIndex += 1;
      chunkBytes = 0;
      parts = [];
    }
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (total > 0) {
          progress.value = Math.min(100, received / total * 100);
          message(`Downloading Finland: ${Math.floor(received / total * 100)}%. Keep this app open.`);
        } else {
          message(`Downloading Finland: ${Math.floor(received / 1024 / 1024)} MB. Keep this app open.`);
        }
        for (let offset = 0; offset < value.byteLength;) {
          const count = Math.min(chunkSize - chunkBytes, value.byteLength - offset);
          parts.push(value.subarray(offset, offset + count));
          chunkBytes += count;
          offset += count;
          if (chunkBytes === chunkSize) await saveChunk();
        }
      }
      if (chunkBytes) await saveChunk();
    } catch (error) {
      await reader.cancel(error).catch(cancelError => console.error("Could not cancel download:", cancelError));
      throw error;
    }
    if (received < 127 || (total > 0 && received !== total)) {
      throw new Error("The map download was incomplete.");
    }
    const manifest = { size: received, chunkSize, chunks: chunkIndex };
    message("Preparing the offline map…");
    await showMap(cache, manifest);
    await cache.put(manifestUrl, new Response(JSON.stringify(manifest), {
      headers: { "content-type": "application/json" }
    }));
    markMapReady();
  } catch (error) {
    console.error(error);
    message(`Could not save the map: ${error.message}. Check your connection and free storage, then try again.`);
    downloadButton.disabled = false;
  } finally {
    progress.hidden = true;
  }
}

async function findLocation() {
  if (!navigator.geolocation) {
    throw new Error("Location is not available in this browser.");
  }
  const position = await new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20000 }));
  const coords = [position.coords.longitude, position.coords.latitude];
  if (marker) marker.remove();
  marker = new maplibregl.Marker({ color: "#12618b" }).setLngLat(coords).addTo(map);
  map.flyTo({ center: coords, zoom: 14 });
  return coords;
}

downloadButton.addEventListener("click", downloadMap);
locateButton.addEventListener("click", async () => {
  message("Finding your location…");
  try {
    await findLocation();
    message("Your location is shown on the map.");
  } catch (error) {
    message(`Location unavailable: ${error.message}`);
  }
});

async function start() {
  if (!("serviceWorker" in navigator) || !("caches" in window)) {
    throw new Error("This browser does not support offline storage. Open the app in Safari or Chrome.");
  }
  await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Offline app setup timed out. Reload while online.")), 120000))
  ]);
  const cache = await caches.open(mapCache);
  const saved = await cache.match(manifestUrl);
  if (saved) {
    try {
      await showMap(cache, await saved.json());
      markMapReady();
    } catch (error) {
      console.error(error);
      downloadButton.hidden = false;
      message(`Could not open the saved map: ${error.message}. Try downloading it again.`);
    }
  } else {
    downloadButton.hidden = false;
    message("Install on your Home Screen first, then download the map in the installed app.");
  }
}

start().catch(error => {
  console.error(error);
  message(`Could not start the map: ${error.message}`);
});
