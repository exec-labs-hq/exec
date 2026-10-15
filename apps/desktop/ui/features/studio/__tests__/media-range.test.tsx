import { expect, test, vi } from "vitest";
import { mediaRangeFetch, studioMediaRangeSource } from "../../../platform/tauri/studio/media-range.js";
import { studioMediaPreviewSource } from "../../../platform/tauri/studio/media.js";

const PROJECT = "cp_11111111-2222-3333-4444-555555555555";
const HASH = "a".repeat(40);
const args = (over: Record<string, unknown> = {}) => ({
  projectId: PROJECT, hash: HASH, ext: "png", start: 0, endInclusive: 3, signal: new AbortController().signal, ...over,
});
const reply = (init: { status?: number; range?: string; length?: string; body?: Uint8Array<ArrayBuffer> }) => {
  const headers: Record<string, string> = {};
  if (init.range) headers["Content-Range"] = init.range;
  if (init.length) headers["Content-Length"] = init.length;
  return vi.fn(async () => new Response(init.body ?? new Uint8Array(4), { status: init.status ?? 206, headers })) as unknown as typeof fetch;
};

test("the range source requires the canonical project, a lowercase 40-hex hash and an allowed extension", () => {
  expect(studioMediaRangeSource(PROJECT, HASH, "png")).toBe(`exec-studio://${PROJECT}/${HASH}.png`);
  expect(studioMediaRangeSource("cp_x", HASH, "png")).toBeNull();
  expect(studioMediaRangeSource(PROJECT, "A".repeat(40), "png")).toBeNull();
  expect(studioMediaRangeSource(PROJECT, HASH, "svg")).toBeNull();
  expect(studioMediaPreviewSource(PROJECT, HASH, "png")).toBe(`exec-studio://${PROJECT}/${HASH}.png`);
  expect(studioMediaPreviewSource(PROJECT, HASH, "webp")).toBe(`exec-studio://${PROJECT}/${HASH}.webp`);
  expect(studioMediaPreviewSource(PROJECT, HASH, "svg" as never)).toBeNull();
  expect(studioMediaPreviewSource(PROJECT, HASH, "png/../x" as never)).toBeNull();
});

test("an exact 206 range with matching headers and body returns the bytes and total", async () => {
  const fetchImpl = reply({ range: "bytes 0-3/10", length: "4" });
  const result = await mediaRangeFetch(args(), fetchImpl);
  expect(result.total).toBe(10);
  expect(result.bytes.byteLength).toBe(4);
  expect(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.headers).toEqual({ Range: "bytes=0-3" });
});

test.each([
  ["status 200", { status: 200, range: "bytes 0-3/10", length: "4" }],
  ["a missing Content-Range", { length: "4" }],
  ["a different range", { range: "bytes 1-4/10", length: "4" }],
  ["an end beyond the total", { range: "bytes 0-3/3", length: "4" }],
  ["a wrong Content-Length", { range: "bytes 0-3/10", length: "5" }],
  ["a short body", { range: "bytes 0-3/10", length: "4", body: new Uint8Array(3) }],
])("%s is refused", async (_name, init) => {
  await expect(mediaRangeFetch(args(), reply(init))).rejects.toThrow();
});

test("invalid references, ranges and an aborted signal never reach fetch", async () => {
  const fetchImpl = reply({ range: "bytes 0-3/10", length: "4" });
  await expect(mediaRangeFetch(args({ ext: "exe" }), fetchImpl)).rejects.toThrow();
  await expect(mediaRangeFetch(args({ start: -1 }), fetchImpl)).rejects.toThrow();
  await expect(mediaRangeFetch(args({ endInclusive: 8 * 1024 * 1024 }), fetchImpl)).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(mediaRangeFetch(args({ signal: controller.signal }), fetchImpl)).rejects.toThrow();
  expect(fetchImpl).not.toHaveBeenCalled();
});
