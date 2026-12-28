export function createChunkSource(cache, manifest, chunkSize, chunkUrl) {
  if (!Number.isSafeInteger(manifest.size) || manifest.size < 127 ||
      manifest.chunkSize !== chunkSize || manifest.chunks !== Math.ceil(manifest.size / chunkSize)) {
    throw new Error("The saved map metadata is invalid.");
  }
  const recentChunks = new Map();
  async function getChunk(index) {
    if (recentChunks.has(index)) {
      const blob = recentChunks.get(index);
      recentChunks.delete(index);
      recentChunks.set(index, blob);
      return blob;
    }
    const response = await cache.match(chunkUrl(index));
    if (!response) throw new Error(`Map data is missing (part ${index + 1}).`);
    const blob = await response.blob();
    const expected = Math.min(chunkSize, manifest.size - index * chunkSize);
    if (blob.size !== expected) throw new Error(`Map data is incomplete (part ${index + 1}).`);
    recentChunks.set(index, blob);
    if (recentChunks.size > 4) recentChunks.delete(recentChunks.keys().next().value);
    return blob;
  }
  return {
    getKey: () => "finland",
    getBytes: async (offset, length) => {
      if (offset < 0 || offset >= manifest.size || length < 0) throw new Error("Invalid map data range.");
      const end = Math.min(offset + length, manifest.size);
      const parts = [];
      while (offset < end) {
        const index = Math.floor(offset / chunkSize);
        const blob = await getChunk(index);
        const start = offset % chunkSize;
        const count = Math.min(end - offset, blob.size - start);
        parts.push(blob.slice(start, start + count));
        offset += count;
      }
      return { data: await new Blob(parts).arrayBuffer() };
    }
  };
}
