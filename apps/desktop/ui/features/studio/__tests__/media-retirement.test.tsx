import { afterEach, expect, test, vi } from "vitest";
import { HASH, PNG, replica, serve } from "./media-support.js";

const replicas: Array<ReturnType<typeof replica>> = [];
afterEach(async () => {
  for (const opened of replicas.splice(0)) await opened.close();
});

function open(fetchImpl: typeof fetch = serve()) {
  const opened = replica(fetchImpl);
  replicas.push(opened);
  return opened;
}

test("detach releases the exact hydrated array immediately after currentness ends", async () => {
  const opened = open();
  await opened.attachment.ensure([HASH]);
  const images = opened.editor.graph.images;
  const owned = images.get(HASH);
  expect(owned).toEqual(PNG);
  opened.state.current = false; // A paused native cleanup retains this actual replica.
  opened.invalidated.mockClear();
  opened.requested.mockClear();

  const detached = opened.attachment.detach();
  expect(images.has(HASH)).toBe(false);
  expect(opened.project.media.has(HASH)).toBe(true);
  await expect(detached).resolves.toBeUndefined();
  await expect(opened.attachment.detach()).resolves.toBeUndefined();
  expect(opened.invalidated).not.toHaveBeenCalled();
  expect(opened.requested).not.toHaveBeenCalled();
});

test("owner disposal synchronously releases hydrated bytes from every original replica", async () => {
  const first = open();
  const second = open();
  const other = first.owner.attach(second.ports);
  await first.attachment.ensure([HASH]);
  await other.ensure([HASH]);
  const firstBytes = first.editor.graph.images.get(HASH);
  const secondBytes = second.editor.graph.images.get(HASH);
  expect(firstBytes).toEqual(PNG);
  expect(secondBytes).toEqual(PNG);
  expect(firstBytes).not.toBe(secondBytes);
  first.state.current = false;
  second.state.current = false;

  const disposed = first.owner.dispose();
  expect(first.editor.graph.images.has(HASH)).toBe(false);
  expect(second.editor.graph.images.has(HASH)).toBe(false);
  await expect(disposed).resolves.toBeUndefined();
  await expect(first.owner.dispose()).resolves.toBeUndefined();
});

test("retirement leaves replacement bytes and unrelated graph images untouched", async () => {
  const opened = open();
  await opened.attachment.ensure([HASH]);
  const replacement = PNG.slice();
  const unrelated = new Uint8Array([1, 2, 3]);
  opened.editor.graph.images.set(HASH, replacement);
  opened.editor.graph.images.set("unrelated", unrelated);

  await opened.attachment.detach();
  expect(opened.editor.graph.images.get(HASH)).toBe(replacement);
  expect(opened.editor.graph.images.get("unrelated")).toBe(unrelated);
});

test("retiring one attachment preserves a newer attachment's installed array", async () => {
  const opened = open();
  await opened.attachment.ensure([HASH]);
  const original = opened.editor.graph.images.get(HASH);
  const newer = opened.owner.attach(opened.ports);
  // Remove the old resident array so the newer attachment performs a real hydration.
  opened.editor.graph.images.delete(HASH);
  await newer.ensure([HASH]);
  const replacement = opened.editor.graph.images.get(HASH);
  expect(replacement).toEqual(PNG);
  expect(replacement).not.toBe(original);

  await opened.attachment.detach();
  expect(opened.editor.graph.images.get(HASH)).toBe(replacement);
  const detached = newer.detach();
  expect(opened.editor.graph.images.has(HASH)).toBe(false);
  await detached;
});

test("cleanup uses the captured original image map when the replica getter changes", async () => {
  const opened = open();
  await opened.attachment.ensure([HASH]);
  const original = opened.editor.graph.images;
  const owned = original.get(HASH)!;
  const replacement = new Map([[HASH, owned]]);
  opened.ports.images = () => replacement;
  opened.state.current = false;

  const detached = opened.attachment.detach();
  expect(original.has(HASH)).toBe(false);
  expect(replacement.get(HASH)).toBe(owned);
  await detached;
});

test("an admitted delayed fetch cannot restore bytes after synchronous retirement", async () => {
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const admitted = new Promise<void>(resolve => { started = resolve; });
  const base = serve();
  const delayed = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    started();
    await waiting; // Exercise physical settlement even when fetch ignores abort.
    return base(url, init);
  }) as typeof fetch;
  const opened = open(delayed);
  opened.attachment.demand(HASH);
  await admitted;
  opened.state.current = false;
  try {
    const detached = opened.attachment.detach();
    expect(opened.editor.graph.images.has(HASH)).toBe(false);
    expect(opened.requested).not.toHaveBeenCalled();
    release();
    await expect(detached).resolves.toBeUndefined();
    expect(opened.editor.graph.images.has(HASH)).toBe(false);
    expect(opened.requested).not.toHaveBeenCalled();
    expect(delayed).toHaveBeenCalledTimes(1);
  } finally {
    release();
  }
});
