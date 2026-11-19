import { afterEach, expect, test, vi } from "vitest";
import { createEditor } from "@exec-studio/core/editor";
import { createProjectDoc } from "@exec-studio/sync";
import { createMediaHydration } from "../runtime/media-hydration.js";
import { createSessionMedia } from "../runtime/session-media.js";
import { createProjectReplica } from "../runtime/project-replica.js";
import { HASH, PNG, PROJECT, record, serve, settle } from "./media-support.js";

vi.mock("@exec-studio/core/editor", async (original) => {
  const actual = await original<typeof import("@exec-studio/core/editor")>();
  return { ...actual, createEditor: vi.fn(actual.createEditor) };
});
// Yjs rejects graph objects created by the engine under the vmThreads pool (see inspector-fixture),
// so only the document binding is stubbed; the editor, replica options and media owner are real.
vi.mock("@exec-studio/sync", async (original) => {
  const actual = await original<typeof import("@exec-studio/sync")>();
  const { SceneGraph } = await import("@exec-studio/scene-graph");
  return {
    ...actual,
    createProjectGraph: () => new SceneGraph(),
    bindProjectGraph: () => ({ destroy: () => undefined, flush: () => undefined }),
  };
});
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });

function session(fetchImpl: typeof fetch) {
  const project = createProjectDoc({ id: PROJECT, title: "Session" });
  project.media.set(HASH, record(HASH, PNG.length));
  const editor = createEditor();
  let epoch = 3, current = true;
  const owner = createMediaHydration({ fetch: fetchImpl });
  const media = createSessionMedia({ media: owner, accountKey: "user_7" }, {
    projectId: PROJECT, getProject: () => project, getEditor: () => editor, getEpoch: () => epoch, isCurrent: () => current,
  });
  cleanup.push(async () => { await owner.dispose(); editor.dispose(); project.doc.destroy(); });
  return { project, editor, media, bump: () => { epoch++; }, retire: () => { current = false; } };
}

test("disabled media is inert: no callbacks, attach and detach do nothing", () => {
  const media = createSessionMedia(undefined, {
    projectId: PROJECT, getProject: () => createProjectDoc({ id: PROJECT, title: "x" }), getEditor: () => null,
    getEpoch: () => 0, isCurrent: () => true,
  });
  expect(media.replicaOptions).toEqual({});
  expect(() => { media.attach(); media.detach(); }).not.toThrow();
});

test("attach with no replica yet is a no-op and never dereferences a null editor", () => {
  const owner = createMediaHydration({ fetch: serve() });
  const attach = vi.spyOn(owner, "attach");
  const media = createSessionMedia({ media: owner, accountKey: "a" }, {
    projectId: PROJECT, getProject: () => createProjectDoc({ id: PROJECT, title: "x" }), getEditor: () => null,
    getEpoch: () => 0, isCurrent: () => true,
  });
  media.attach();
  expect(attach).not.toHaveBeenCalled();
});

test("demand before attach is a no-op; after attach it hydrates through the real replica identities", async () => {
  const fetchImpl = serve();
  const s = session(fetchImpl);
  s.media.replicaOptions.onImageDemand?.(HASH);
  await settle();
  expect(fetchImpl).not.toHaveBeenCalled();
  s.media.attach();
  s.media.attach();
  s.media.replicaOptions.onImageDemand?.(HASH);
  await settle();
  expect(s.editor.graph.images.get(HASH)).toEqual(PNG);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("demand is active only while the document has media and pixels come from the record", () => {
  const s = session(serve());
  expect(s.media.replicaOptions.imageDemandActive?.()).toBe(true);
  expect(s.media.replicaOptions.imagePixels?.(HASH)).toBe(1);
  expect(s.media.replicaOptions.imagePixels?.("b".repeat(40))).toBeUndefined();
  expect(s.media.replicaOptions.imageSize?.(HASH)).toEqual({ bytes: PNG.byteLength, pixels: 1 });
  expect(s.media.replicaOptions.imageSize?.("b".repeat(40))).toBeUndefined();
  s.project.media.delete(HASH);
  expect(s.media.replicaOptions.imageDemandActive?.()).toBe(false);
});

test("a changed session epoch fences an in-flight request, and detach stops later demand", async () => {
  const base = serve();
  let s!: ReturnType<typeof session>;
  const epochBump = vi.fn(async (url: string | URL | Request, init?: RequestInit) => { s.bump(); return base(url, init); }) as unknown as typeof fetch;
  s = session(epochBump);
  s.media.attach();
  s.media.replicaOptions.onImageDemand?.(HASH);
  await settle();
  expect(s.editor.graph.images.has(HASH)).toBe(false);
  s.media.detach();
  s.media.detach();
  s.media.replicaOptions.onImageDemand?.(HASH);
  await settle();
  expect(epochBump).toHaveBeenCalledTimes(1);
});

test("the replica passes the optional callbacks only when present", () => {
  const options = {
    clientId: "c", pageId: null, isLive: () => true,
    history: () => ({ revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null }),
    getViewportSize: () => ({ width: 1, height: 1 }), settleInput: () => undefined, admit: () => true,
    onRefused: () => undefined, onFailure: () => undefined, undo: async () => undefined, redo: async () => undefined,
  };
  const plain = createProjectReplica(createProjectDoc({ id: PROJECT, title: "a" }), options);
  const demand = vi.fn();
  const wired = createProjectReplica(createProjectDoc({ id: PROJECT, title: "b" }), { ...options, onImageDemand: demand });
  cleanup.push(() => { plain.dispose(); wired.dispose(); });
  const [plainArgs, wiredArgs] = vi.mocked(createEditor).mock.calls.slice(-2).map(([argument]) => argument ?? {});
  expect("onImageDemand" in (plainArgs ?? {})).toBe(false);
  expect("imageDemandActive" in (plainArgs ?? {})).toBe(false);
  expect("imagePixels" in (plainArgs ?? {})).toBe(false);
  expect("imageSize" in (plainArgs ?? {})).toBe(false);
  expect(wiredArgs?.onImageDemand).toBe(demand);
});
