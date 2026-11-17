import { afterEach, expect, test, vi } from "vitest";
import { MediaEnsureError } from "../model/media-contracts.js";
import { HASH, PNG, replica, serve, settle } from "./media-support.js";

let open: ReturnType<typeof replica> | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});
const code = (n: number) => n.toString(16).padStart(40, "0");
const reason = async (promise: Promise<unknown>) => {
  try { await promise; } catch (error) { return error instanceof MediaEnsureError ? error : undefined; }
  return undefined;
};

test("ensure installs the cache's own array and verify is empty; the draw check is exact", async () => {
  open = replica();
  await open.attachment.ensure([HASH, HASH]);
  expect(open.attachment.verify([HASH])).toEqual([]);
  expect(() => open?.attachment.verifyOrThrow([HASH])).not.toThrow();
  expect(open.editor.graph.images.get(HASH)).toEqual(PNG);
});

test("verify rejects a re-installed different array with the same hash and foreign bytes", async () => {
  open = replica();
  await open.attachment.ensure([HASH]);
  open.editor.graph.images.set(HASH, PNG.slice());
  expect(open.attachment.verify([HASH])).toEqual([HASH]);
  const thrown = (() => { try { open?.attachment.verifyOrThrow([HASH]); } catch (error) { return error; } })();
  expect(thrown).toBeInstanceOf(MediaEnsureError);
  expect((thrown as MediaEnsureError).reason).toBe("evicted");
  const foreign = replica(serve());
  foreign.editor.graph.images.set(HASH, PNG);
  expect(foreign.attachment.verify([HASH])).toEqual([HASH]);
  await foreign.close();
});

test("ensure replaces foreign bytes with its own verified array", async () => {
  const fetchImpl = serve();
  open = replica(fetchImpl);
  const foreign = PNG.slice();
  open.editor.graph.images.set(HASH, foreign);
  open.attachment.demand(HASH);
  await settle();
  expect(open.editor.graph.images.get(HASH)).toBe(foreign);
  expect(fetchImpl).not.toHaveBeenCalled();
  await open.attachment.ensure([HASH]);
  expect(open.editor.graph.images.get(HASH)).not.toBe(foreign);
  expect(open.attachment.verify([HASH])).toEqual([]);
});

test("a set that cannot be simultaneously resident is refused before any fetch", async () => {
  const fetchImpl = serve();
  const MIB = 100 * 1024 * 1024;
  open = replica(fetchImpl, [1, 2, 3, 4, 5].map((n) => [code(n), MIB] as [string, number]));
  const error = await reason(open.attachment.ensure([1, 2, 3, 4, 5].map(code)));
  expect(error?.reason).toBe("capacity");
  expect(error?.copy).toBe("These 5 images are too large to export together. Export fewer images at once.");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("more distinct hashes than cache entries is refused as capacity", async () => {
  const fetchImpl = serve();
  const many = Array.from({ length: 513 }, (_, n) => [code(n + 1), 1] as [string, number]);
  open = replica(fetchImpl, many);
  const error = await reason(open.attachment.ensure(many.map(([hash]) => hash)));
  expect(error?.reason).toBe("capacity");
  expect(fetchImpl).not.toHaveBeenCalled();
});

test("a missing record or a failed fetch refuses with the failed count, never a hole", async () => {
  open = replica();
  const missing = await reason(open.attachment.ensure([HASH, code(9)]));
  expect(missing?.reason).toBe("failed");
  expect(missing?.copy).toBe("1 of 2 images could not be loaded, so the export was not created. Try again.");
  const bad = replica(serve(new Uint8Array(PNG.length), PNG.length));
  const error = await reason(bad.attachment.ensure([HASH]));
  expect(error?.reason).toBe("failed");
  expect(bad.editor.graph.images.has(HASH)).toBe(false);
  await bad.close();
});

test("an aborted ensure refuses with the cancelled copy", async () => {
  open = replica();
  const controller = new AbortController();
  controller.abort();
  const error = await reason(open.attachment.ensure([HASH], controller.signal));
  expect(error?.reason).toBe("aborted");
  expect(error?.copy).toBe("The export was cancelled.");
});

test("detach removes only its own entries, never rejects, and a disposed owner can attach again", async () => {
  const fetchImpl = serve();
  open = replica(fetchImpl);
  const other = open.owner.attach({ ...open.ports });
  await open.attachment.ensure([HASH]);
  await other.ensure([HASH]);
  await expect(open.attachment.detach()).resolves.toBeUndefined();
  expect(open.attachment.verify([HASH])).toEqual([HASH]);
  await open.owner.dispose();
  const again = open.owner.attach({ ...open.ports });
  await again.ensure([HASH]);
  expect(again.verify([HASH])).toEqual([]);
  expect(vi.mocked(fetchImpl).mock.calls.length).toBeGreaterThanOrEqual(3);
});
