export const packDirectory = "finland-offline-packs-v1";
const idPattern = /^[a-z0-9-]+$/;

export function validatePack(pack) {
  if (!pack || !idPattern.test(pack.id) || !idPattern.test(pack.build) ||
      pack.engine !== "3.9.0" || typeof pack.name !== "string" ||
      !Array.isArray(pack.bounds) || pack.bounds.length !== 4 ||
      !pack.bounds.every(Number.isFinite) ||
      pack.bounds[0] >= pack.bounds[2] || pack.bounds[1] >= pack.bounds[3] ||
      !Number.isSafeInteger(pack.searchBytes) || pack.searchBytes < 2 ||
      !Number.isSafeInteger(pack.routingBytes) || pack.routingBytes < 1024) {
    throw new Error("The regional pack metadata is invalid.");
  }
  return pack;
}

export function packKey(pack) {
  validatePack(pack);
  return `${pack.id}-${pack.build}`;
}

export function validateCatalog(catalog) {
  if (catalog?.version !== 1 || !Array.isArray(catalog.packs) || !catalog.packs.length) {
    throw new Error("The regional pack catalogue is invalid.");
  }
  catalog.packs.forEach(validatePack);
  if (new Set(catalog.packs.map(pack => pack.id)).size !== catalog.packs.length ||
      new Set(catalog.packs.map(pack => pack.build)).size !== 1) {
    throw new Error("The regional pack catalogue contains incompatible packs.");
  }
  return catalog;
}

export async function openPackDirectory() {
  if (!navigator.storage?.getDirectory) {
    throw new Error("Offline search and directions require a browser with private file storage. Update iOS and Safari.");
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(packDirectory, { create: true });
}

export async function listPacks(directory) {
  const packs = [];
  for await (const [key, entry] of directory.entries()) {
    if (entry.kind !== "directory") continue;
    let file;
    try {
      file = await entry.getFileHandle("manifest.json");
    } catch (error) {
      if (error.name === "NotFoundError") continue; // Interrupted downloads have no manifest.
      throw error;
    }
    const pack = validatePack(JSON.parse(await (await file.getFile()).text()));
    if (packKey(pack) !== key) throw new Error("A saved regional pack has invalid metadata.");
    for (const [name, size] of [["search.json", pack.searchBytes], ["routing.tar", pack.routingBytes]]) {
      try {
        const handle = await entry.getFileHandle(name);
        if ((await handle.getFile()).size !== size) {
          pack.problem = `The saved ${pack.name} pack is incomplete. Remove it and download it again.`;
        }
      } catch (error) {
        if (error.name !== "NotFoundError") throw error;
        pack.problem = `The saved ${pack.name} pack is incomplete. Remove it and download it again.`;
      }
    }
    packs.push(pack);
  }
  return packs;
}

export async function savePack(directory, pack, base, onProgress) {
  const key = packKey(pack);
  const target = await directory.getDirectoryHandle(key, { create: true });
  let received = 0;
  try {
    for (const [name, suffix, expected] of [
      ["search.json", "search.json", pack.searchBytes],
      ["routing.tar", "routing.tar", pack.routingBytes]
    ]) {
      const response = await fetch(`${base}${pack.build}/${pack.id}.${suffix}`, { cache: "no-store" });
      if (!response.ok || !response.body) throw new Error(`Regional download failed (${response.status}).`);
      const reader = response.body.getReader();
      const handle = await target.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > expected) throw new Error("The regional download has an unexpected size.");
          await writable.write(value);
          received += value.byteLength;
          onProgress(received, pack.searchBytes + pack.routingBytes);
        }
        if (size !== expected) throw new Error("The regional download was incomplete.");
        await writable.close();
      } catch (error) {
        await writable.abort().catch(abortError => console.error("Could not abort regional save:", abortError));
        await reader.cancel(error).catch(cancelError => console.error("Could not cancel regional download:", cancelError));
        throw error;
      } finally {
        reader.releaseLock();
      }
    }
    const searchFile = await target.getFileHandle("search.json");
    validatePlaces(JSON.parse(await (await searchFile.getFile()).text()));
    const manifest = await target.getFileHandle("manifest.json", { create: true });
    const writable = await manifest.createWritable();
    await writable.write(JSON.stringify(pack));
    await writable.close();
  } catch (error) {
    await directory.removeEntry(key, { recursive: true }).catch(cleanupError =>
      console.error("Could not remove incomplete regional pack:", cleanupError));
    throw error;
  }
}

export function validCoordinates(coords) {
  return Array.isArray(coords) && coords.length === 2 && coords.every(Number.isFinite) &&
    Math.abs(coords[0]) <= 180 && Math.abs(coords[1]) <= 90;
}

export function validatePlaces(places) {
  if (!Array.isArray(places) || places.some(place =>
    typeof place.id !== "string" || typeof place.name !== "string" ||
    typeof place.label !== "string" || typeof place.aliases !== "string" ||
    !validCoordinates(place.coords))) {
    throw new Error("The regional search index is invalid.");
  }
  return places;
}

export function normalize(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function searchPlaces(places, query, center) {
  const text = normalize(query);
  if (text.length < 2) return [];
  const tokens = text.split(" ");
  return places.flatMap(place => {
    const name = normalize(place.name);
    const words = normalize(`${place.name} ${place.label} ${place.aliases}`).split(" ");
    if (!tokens.every(token => words.some(word => word.startsWith(token)))) return [];
    const rank = name === text ? 0 : name.startsWith(text) ? 1 : 2;
    const distance = validCoordinates(center)
      ? Math.hypot((place.coords[0] - center[0]) * Math.cos(center[1] * Math.PI / 180), place.coords[1] - center[1])
      : 0;
    return [{ ...place, rank, distance }];
  }).sort((a, b) => a.rank - b.rank || a.distance - b.distance || a.name.localeCompare(b.name, "fi")).slice(0, 20);
}

export function readTarIndex(read, size) {
  const index = new Map();
  const decoder = new TextDecoder();
  const header = new Uint8Array(512);
  const text = (start, end) => decoder.decode(header.subarray(start, end)).replace(/\0.*$/s, "").trim();
  let offset = 0;
  while (offset + 512 <= size) {
    if (read(header, offset) !== 512) throw new Error("The routing archive is incomplete.");
    if (header.every(byte => byte === 0)) break;
    const checksum = parseInt(text(148, 156), 8);
    const actual = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    if (checksum !== actual) throw new Error("The routing archive has an invalid header.");
    const length = parseInt(text(124, 136), 8);
    if (!Number.isSafeInteger(length) || length < 0 || offset + 512 + length > size) {
      throw new Error("The routing archive is incomplete.");
    }
    const prefix = text(345, 500);
    const name = `${prefix ? `${prefix}/` : ""}${text(0, 100)}`.replace(/^\.\//, "");
    if ((header[156] === 0 || header[156] === 48) && /^[012]\/(?:\d{3}\/)*\d{3}\.gph$/.test(name)) {
      if (index.has(name)) throw new Error("The routing archive contains duplicate tiles.");
      index.set(name, { offset: offset + 512, length });
    }
    offset += 512 + Math.ceil(length / 512) * 512;
  }
  if (!index.size) throw new Error("The routing archive contains no routing tiles.");
  return index;
}

export function decodePolyline(encoded) {
  const coordinates = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  function component() {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      if (index >= encoded.length || shift > 30) throw new Error("The route geometry is invalid.");
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) throw new Error("The route geometry is invalid.");
      result |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  }
  while (index < encoded.length) {
    lat += component();
    lon += component();
    const coords = [lon / 1e6, lat / 1e6];
    if (!validCoordinates(coords)) throw new Error("The route geometry is invalid.");
    coordinates.push(coords);
  }
  return coordinates;
}

export function routeResult(response) {
  const trip = response?.trip;
  if (trip?.status !== 0 || !Array.isArray(trip.legs) || !trip.legs.length ||
      !Number.isFinite(trip.summary?.length) || trip.summary.length < 0 ||
      !Number.isFinite(trip.summary?.time) || trip.summary.time < 0 ||
      trip.legs.some(leg => typeof leg.shape !== "string" || !Array.isArray(leg.maneuvers) ||
        leg.maneuvers.some(step => typeof step.instruction !== "string" ||
          !Number.isFinite(step.length) || step.length < 0 || !Number.isFinite(step.time) || step.time < 0))) {
    throw new Error("The offline router returned an invalid route.");
  }
  const coordinates = trip.legs.flatMap(leg => decodePolyline(leg.shape));
  if (coordinates.length < 2) throw new Error("The offline router returned an empty route.");
  const instructions = trip.legs.flatMap(leg => leg.maneuvers.map(step => ({
    text: step.instruction, distance: step.length, time: step.time
  })));
  return { coordinates, instructions, distance: trip.summary.length, time: trip.summary.time };
}
