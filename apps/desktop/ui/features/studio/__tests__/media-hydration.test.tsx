import { afterEach, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { HASH, PNG, hang, replica, serve, settle } from "./media-support.js";

let open: ReturnType<typeof replica> | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await open?.close();
  open = undefined;
});

test("a demanded registered image is fetched by range, hash verified and installed without touching the document", async () => {
  const fetchImpl = serve();
  open = replica(fetchImpl);
  const before = open.editor.undo.canUndo;
  open.attachment.demand(HASH);
  await settle();
  expect(open.editor.graph.images.get(HASH)).toEqual(PNG);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  const url = String(vi.mocked(fetchImpl).mock.calls[0]?.[0]);
  expect(url).toBe(`exec-studio://cp_11111111-2222-3333-4444-555555555555/${HASH}.png`);
  expect(open.invalidated).toHaveBeenCalled();
  expect(open.requested).toHaveBeenCalled();
  expect(open.editor.undo.canUndo).toBe(before);
  expect(open.project.media.has(HASH)).toBe(true);
});

test("many demands of one image share one request", async () => {
  const fetchImpl = serve();
  open = replica(fetchImpl);
  for (let i = 0; i < 50; i++) open.attachment.demand(HASH);
  await settle();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("a corrupted body fails the exact hash, installs nothing and is not retried inside the failure window", async () => {
  const bad = PNG.slice();
  bad.fill(0xff, bad.length - 1);
  const fetchImpl = serve(bad, PNG.length);
  open = replica(fetchImpl);
  open.attachment.demand(HASH);
  await settle();
  open.attachment.demand(HASH);
  await settle();
  expect(open.editor.graph.images.has(HASH)).toBe(false);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("a record overwritten while the request is in flight discards the result", async () => {
  let project: ReturnType<typeof replica>["project"] | undefined;
  const base = serve();
  const overwrite = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    project?.media.get(HASH)?.set("width", 2);
    return base(url, init);
  }) as unknown as typeof fetch;
  open = replica(overwrite);
  project = open.project;
  open.attachment.demand(HASH);
  await settle();
  expect(open.editor.graph.images.has(HASH)).toBe(false);
});

test("a changed open epoch while in flight discards the result", async () => {
  const base = serve();
  let state: ReturnType<typeof replica>["state"] | undefined;
  const bump = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (state) state.open += 1;
    return base(url, init);
  }) as unknown as typeof fetch;
  open = replica(bump);
  state = open.state;
  open.attachment.demand(HASH);
  await settle();
  expect(open.editor.graph.images.has(HASH)).toBe(false);
});

test("a retired replica requests and installs nothing", async () => {
  const fetchImpl = serve();
  open = replica(fetchImpl);
  open.state.current = false;
  open.attachment.demand(HASH);
  await settle();
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(open.editor.graph.images.has(HASH)).toBe(false);
});

test("a wrong Content-Range is refused", async () => {
  const wrong = vi.fn(async () => new Response(PNG, {
    status: 206,
    headers: { "Content-Range": `bytes 0-${PNG.length - 1}/${PNG.length + 5}`, "Content-Length": String(PNG.length) },
  })) as unknown as typeof fetch;
  open = replica(wrong);
  open.attachment.demand(HASH);
  await settle();
  expect(open.editor.graph.images.has(HASH)).toBe(false);
});

test("an image larger than one range is assembled sequentially and verified", async () => {
  const { computeImageHash } = await import("@exec-studio/scene-graph/images");
  const big = new Uint8Array(9 * 1024 * 1024).map((_, i) => (i * 31) & 0xff);
  const hash = computeImageHash(big);
  let running = 0, peak = 0;
  const base = serve(big);
  const tracked = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    running++; peak = Math.max(peak, running);
    try { return await base(url, init); } finally { running--; }
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  open = replica(tracked, [[hash, big.length]]);
  open.attachment.demand(hash);
  await settle();
  expect(Buffer.compare(open.editor.graph.images.get(hash) ?? new Uint8Array(), big)).toBe(0);
  expect(tracked).toHaveBeenCalledTimes(2);
  expect(peak).toBe(1);
});

test("one 30 second deadline covers the request; an expired key makes no further request", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const fetchImpl = hang();
  open = replica(fetchImpl);
  open.attachment.demand(HASH);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(open.editor.graph.images.has(HASH)).toBe(false);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2);
  open.attachment.demand(HASH); // inside the failure window: no second request
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("queue wait consumes the same intake deadline, so a key expiring in the queue never requests", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const hashes = ["a", "b", "c"].map((c) => c.repeat(40));
  const fetchImpl = hang();
  open = replica(fetchImpl, hashes.map((h) => [h, 10] as [string, number]));
  for (const hash of hashes) open.attachment.demand(hash);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(30_001);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test("a changed record map type is ignored: unknown hashes are never requested", async () => {
  const fetchImpl = serve();
  open = replica(fetchImpl);
  open.project.media.set(HASH, new Y.Map<unknown>([["hash", HASH]]));
  open.attachment.demand(HASH);
  open.attachment.demand("f".repeat(40));
  await settle();
  expect(fetchImpl).not.toHaveBeenCalled();
});
