import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createEditor } from "@exec-studio/core/editor";
import { derivedFillKey } from "@exec-studio/scene-graph";
import { createProjectDoc } from "@exec-studio/sync";
import { useCanvasImport } from "../runtime/useCanvasImport.js";
import { UNSUPPORTED_VIDEO_FORMAT_MESSAGE } from "../model/media-policy.js";
import type { StudioFileOperationStatus } from "../model/file-operation.js";
import type { StudioProjectView } from "../model/project-view.js";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { PNG, PROJECT, settle } from "./media-support.js";

const native = vi.hoisted(() => ({
  importMedia: vi.fn(),
  deriveStatus: vi.fn(),
  fetchDerived: vi.fn(),
  query: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("../../../platform/tauri/studio/media.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/studio/media.js")>()),
  studioMediaImport: native.importMedia,
  studioMediaDeriveStatus: native.deriveStatus,
  fetchDerivedMediaImage: native.fetchDerived,
}));
vi.mock("../api/files.js", () => ({
  fileOperationResult: native.query,
  cancelFileOperation: vi.fn(async () => ({})),
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: native.listen }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIDEO_HASH = "a".repeat(40);
const AUDIO_HASH = "b".repeat(40);

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let owner: ReturnType<typeof useCanvasImport>;
const listeners = new Map<string, (payload: unknown) => void>();
const unlistenSpies = new Map<string, ReturnType<typeof vi.fn>>();

const session = {
  settle: vi.fn(async () => {}),
  getCanEdit: vi.fn(() => true),
  isCurrent: vi.fn(() => true),
};

function setupMockListeners() {
  listeners.clear();
  unlistenSpies.clear();
  native.listen.mockImplementation(async (name: string, cb: (payload: unknown) => void) => {
    listeners.set(name, cb);
    const stop = vi.fn(() => {
      if (listeners.get(name) === cb) listeners.delete(name);
    });
    unlistenSpies.set(name, stop);
    return stop;
  });
}

async function mountWith(project: ReturnType<typeof createProjectDoc> | null, editor: ReturnType<typeof createEditor> | null) {
  setupMockListeners();
  const tab = { projectId: PROJECT } as CanvasWorkspaceTab;
  const view = { clientId: "client-one", project, editor } as unknown as StudioProjectView;
  function Probe() {
    owner = useCanvasImport(tab, view, () => session);
    return <output>{owner.importToast?.description ?? "idle"}</output>;
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.clearAllMocks();
});

test("canvas with no video/audio media attaches zero studio://derived listeners and makes zero derive status calls", async () => {
  const project = createProjectDoc({ id: PROJECT, title: "Images only" });
  const editor = createEditor();
  try {
    await mountWith(project, editor);
    expect(listeners.has("studio://derived")).toBe(false);
    expect(native.deriveStatus).not.toHaveBeenCalled();
    expect(native.fetchDerived).not.toHaveBeenCalled();
  } finally {
    editor.dispose();
    project.doc.destroy();
  }
});

test("unsupported video format (.webm/.mkv/.avi) shows exact plain message and creates no node", async () => {
  const project = createProjectDoc({ id: PROJECT, title: "Video" });
  const editor = createEditor();
  const beforeNodes = editor.graph.nodes.size;
  try {
    await mountWith(project, editor);
    native.importMedia.mockResolvedValue({ state: "pending", operationToken: "tok-webm" });
    native.query.mockResolvedValue({ state: "pending" });
    await act(async () => owner.importMedia({ source: "drop", dropToken: "cap-webm", at: { x: 10, y: 20 } }));

    const fileOp = listeners.get("studio://file-operation")!;
    await act(async () =>
      fileOp({
        projectId: PROJECT,
        operationToken: "tok-webm",
        status: {
          state: "failed",
          error: {
            code: "unsupported_video_format",
            message: "/private/path/clip.webm",
            retryable: false,
            details: { code: "unsupported_video_format", fileName: "clip.webm" },
          },
        } satisfies StudioFileOperationStatus,
      }),
    );

    expect(owner.importToast?.description).toBe(
      "Exec can't read this video format. Convert it to MP4 or MOV and add it again.",
    );
    expect(owner.importToast?.description).toBe(UNSUPPORTED_VIDEO_FORMAT_MESSAGE);
    expect(editor.graph.nodes.size).toBe(beforeNodes);
    expect(listeners.has("studio://derived")).toBe(false);
  } finally {
    editor.dispose();
    project.doc.destroy();
  }
});

test("lazily subscribes to studio://derived on video/audio import and installs poster/waveform fills", async () => {
  const project = createProjectDoc({ id: PROJECT, title: "Media" });
  const editor = createEditor();
  const requestRender = vi.spyOn(editor, "requestRender");
  const posterBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  native.deriveStatus.mockResolvedValue({
    [VIDEO_HASH]: { poster: "queued", sprite: "queued", peaks: "queued", proxy: "missing" },
    [AUDIO_HASH]: { poster: "missing", sprite: "missing", peaks: "ready", proxy: "missing" },
  });
  native.fetchDerived.mockImplementation(async ({ file }: { file: string }) =>
    file === "poster-v1.jpg" ? posterBytes : PNG,
  );
  try {
    await mountWith(project, editor);
    expect(listeners.has("studio://derived")).toBe(false);

    // Simulate video and audio records arriving from native import via Yjs sync.
    await act(async () => {
      project.media.set(
        VIDEO_HASH,
        new Y.Map<unknown>(
          Object.entries({
            kind: "video",
            hash: VIDEO_HASH,
            ext: "mp4",
            mime: "video/mp4",
            bytes: 1_000_000,
            width: 1920,
            height: 1080,
            source: "imported",
            durationMs: 5_000,
            fps: 30,
          }),
        ),
      );
      project.media.set(
        AUDIO_HASH,
        new Y.Map<unknown>(
          Object.entries({
            kind: "audio",
            hash: AUDIO_HASH,
            ext: "mp3",
            mime: "audio/mpeg",
            bytes: 120_000,
            width: 0,
            height: 0,
            source: "imported",
            durationMs: 12_000,
          }),
        ),
      );
      await settle();
    });

    expect(listeners.has("studio://derived")).toBe(true);
    expect(native.deriveStatus).toHaveBeenCalledWith({
      project_id: PROJECT,
      hashes: expect.arrayContaining([VIDEO_HASH, AUDIO_HASH]),
    });

    // Audio peaks was already 'ready' -> hydrated immediately without waiting for event.
    const audioFillKey = derivedFillKey(AUDIO_HASH, "audio");
    expect(editor.graph.images.get(audioFillKey)).toEqual(PNG);

    // Video poster transitions to 'ready' via studio://derived -> hydrated lazily.
    const videoFillKey = derivedFillKey(VIDEO_HASH, "video");
    expect(editor.graph.images.has(videoFillKey)).toBe(false);
    await act(async () => {
      listeners.get("studio://derived")!({
        projectId: PROJECT,
        hash: VIDEO_HASH,
        recipe: "poster-v1",
        state: "ready",
      });
      await settle();
    });
    expect(editor.graph.images.get(videoFillKey)).toEqual(posterBytes);
    expect(requestRender).toHaveBeenCalled();

    // Unmount cleans up studio://derived listener and clears owned derived buffers.
    await act(async () => root!.unmount());
    root = undefined;
    expect(unlistenSpies.get("studio://derived")).toHaveBeenCalledOnce();
    expect(editor.graph.images.has(videoFillKey)).toBe(false);
    expect(editor.graph.images.has(audioFillKey)).toBe(false);
  } finally {
    editor.dispose();
    project.doc.destroy();
  }
});

test("unmounting during an in-flight derived poster fetch aborts and ignores late resolution", async () => {
  const project = createProjectDoc({ id: PROJECT, title: "Race" });
  const editor = createEditor();
  project.media.set(
    VIDEO_HASH,
    new Y.Map<unknown>(
      Object.entries({
        kind: "video",
        hash: VIDEO_HASH,
        ext: "mp4",
        mime: "video/mp4",
        bytes: 500_000,
        width: 1280,
        height: 720,
        source: "imported",
      }),
    ),
  );
  native.deriveStatus.mockResolvedValue({
    [VIDEO_HASH]: { poster: "ready", sprite: "missing", peaks: "missing", proxy: "missing" },
  });
  let resolveFetch!: (bytes: Uint8Array) => void;
  let capturedSignal: AbortSignal | undefined;
  native.fetchDerived.mockImplementation(({ signal }: { signal: AbortSignal }) => {
    capturedSignal = signal;
    return new Promise<Uint8Array>((resolve) => {
      resolveFetch = resolve;
    });
  });

  try {
    await mountWith(project, editor);
    await act(async () => settle());
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal!.aborted).toBe(false);

    await act(async () => root!.unmount());
    root = undefined;
    expect(capturedSignal!.aborted).toBe(true);

    resolveFetch(PNG);
    await settle();
    expect(editor.graph.images.has(derivedFillKey(VIDEO_HASH, "video"))).toBe(false);
  } finally {
    editor.dispose();
    project.doc.destroy();
  }
});
