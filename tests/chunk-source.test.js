import assert from "node:assert/strict";
import { test } from "node:test";
import { createChunkSource } from "../src/chunk-source.js";

test("reads map bytes across chunk boundaries and detects incomplete chunks", async () => {
  const bytes = Uint8Array.from({ length: 130 }, (_, index) => index);
  const entries = new Map();
  for (let index = 0; index < 3; index++) {
    entries.set(String(index), bytes.slice(index * 64, (index + 1) * 64));
  }
  const cache = { match: async key => entries.has(key) ? new Response(entries.get(key)) : undefined };
  const source = createChunkSource(cache, { size: 130, chunkSize: 64, chunks: 3 }, 64, String);
  const result = await source.getBytes(62, 68);
  assert.deepEqual(new Uint8Array(result.data), bytes.slice(62));
  assert.deepEqual(new Uint8Array((await source.getBytes(125, 64)).data), bytes.slice(125));

  entries.delete("1");
  const incomplete = createChunkSource(cache, { size: 130, chunkSize: 64, chunks: 3 }, 64, String);
  await assert.rejects(incomplete.getBytes(62, 3), /missing/);
  assert.throws(() => createChunkSource(cache, { size: 130, chunkSize: 64, chunks: 2 }, 64, String), /invalid/);
});
