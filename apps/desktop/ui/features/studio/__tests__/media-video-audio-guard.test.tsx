import { afterEach, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  NATIVE_AUDIO_MAX_BYTES,
  NATIVE_FILE_MAX_BYTES,
  NATIVE_VIDEO_MAX_BYTES,
  SUPPORTED_AUDIO_EXTENSIONS,
  SUPPORTED_VIDEO_EXTENSIONS,
  snapshotMediaRecord,
} from "../model/media-policy.js";
import { createSessionMedia } from "../runtime/session-media.js";
import {
  fetchDerivedMediaImage,
  studioMediaDerivedSource,
  studioMediaDeriveStatus,
} from "../../../platform/tauri/studio/media.js";
import { HASH, PNG, PROJECT, replica, serve, settle } from "./media-support.js";

const VIDEO_HASH = "b".repeat(40);
const AUDIO_HASH = "c".repeat(40);
const DERIVED_HASH = "d".repeat(40);

let open: ReturnType<typeof replica> | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  vi.restoreAllMocks();
});

test("media-policy exports per-kind limits and supported video/audio extensions", () => {
  expect(NATIVE_FILE_MAX_BYTES).toBe(100 * 1024 * 1024);
  expect(NATIVE_AUDIO_MAX_BYTES).toBe(512 * 1024 * 1024);
  expect(NATIVE_VIDEO_MAX_BYTES).toBe(8 * 1024 * 1024 * 1024);
  expect([...SUPPORTED_VIDEO_EXTENSIONS]).toEqual(["mp4", "mov", "m4v"]);
  expect([...SUPPORTED_AUDIO_EXTENSIONS]).toEqual(["m4a", "mp3", "wav", "aac", "aiff"]);
});

test("snapshotMediaRecord defaults absent kind to image and validates video, audio, and derived records", () => {
  const make = (fields: Record<string, unknown>) => {
    const doc = new Y.Doc();
    const map = doc.getMap<unknown>("m");
    for (const [k, v] of Object.entries(fields)) map.set(k, v);
    return map;
  };

  // Legacy image record without kind defaults to kind: 'image'.
  expect(
    snapshotMediaRecord(
      HASH,
      make({ hash: HASH, ext: "png", mime: "image/png", bytes: 2048, width: 100, height: 80, source: "imported" }),
    ),
  ).toMatchObject({ kind: "image", hash: HASH, ext: "png", bytes: 2048 });

  // Derived image record is accepted.
  expect(
    snapshotMediaRecord(
      DERIVED_HASH,
      make({
        kind: "image",
        hash: DERIVED_HASH,
        ext: "jpg",
        mime: "image/jpeg",
        bytes: 16_000,
        width: 480,
        height: 270,
        source: "derived",
      }),
    ),
  ).toMatchObject({ kind: "image", source: "derived" });

  // Video up to 8 GiB with optional metadata.
  expect(
    snapshotMediaRecord(
      VIDEO_HASH,
      make({
        kind: "video",
        hash: VIDEO_HASH,
        ext: "mp4",
        mime: "video/mp4",
        bytes: NATIVE_VIDEO_MAX_BYTES,
        width: 3840,
        height: 2160,
        source: "imported",
        durationMs: 9_500,
        fps: 30,
        hasAudio: true,
        codec: "hvc1",
        rotation: 90,
        vfr: true,
        bitrateKbps: 25_000,
      }),
    ),
  ).toMatchObject({ kind: "video", durationMs: 9_500, fps: 30, hasAudio: true, rotation: 90, vfr: true });
  expect(
    snapshotMediaRecord(
      VIDEO_HASH,
      make({
        kind: "video",
        hash: VIDEO_HASH,
        ext: "mp4",
        mime: "video/mp4",
        bytes: NATIVE_VIDEO_MAX_BYTES + 1,
        width: 1920,
        height: 1080,
        source: "imported",
      }),
    ),
  ).toBeUndefined();

  // Audio up to 512 MiB with omitted or 0 dimensions.
  expect(
    snapshotMediaRecord(
      AUDIO_HASH,
      make({
        kind: "audio",
        hash: AUDIO_HASH,
        ext: "mp3",
        mime: "audio/mpeg",
        bytes: NATIVE_AUDIO_MAX_BYTES,
        source: "imported",
        durationMs: 60_000,
        hasAudio: true,
      }),
    ),
  ).toMatchObject({ kind: "audio", width: 0, height: 0, durationMs: 60_000 });
  expect(
    snapshotMediaRecord(
      AUDIO_HASH,
      make({
        kind: "audio",
        hash: AUDIO_HASH,
        ext: "mp3",
        mime: "audio/mpeg",
        bytes: NATIVE_AUDIO_MAX_BYTES + 1,
        source: "imported",
      }),
    ),
  ).toBeUndefined();
});

test("R5/R18 regression: media-queue NEVER fetches kind: 'video' or kind: 'audio' records", async () => {
  const fetchImpl = serve();
  open = replica(fetchImpl, [[HASH, PNG.length]]);
  open.project.media.set(
    VIDEO_HASH,
    new Y.Map<unknown>(
      Object.entries({
        kind: "video",
        hash: VIDEO_HASH,
        ext: "mp4",
        mime: "video/mp4",
        bytes: 500 * 1024 * 1024,
        width: 1920,
        height: 1080,
        source: "imported",
        durationMs: 10_000,
        fps: 30,
      }),
    ),
  );
  open.project.media.set(
    AUDIO_HASH,
    new Y.Map<unknown>(
      Object.entries({
        kind: "audio",
        hash: AUDIO_HASH,
        ext: "mp3",
        mime: "audio/mpeg",
        bytes: 32 * 1024 * 1024,
        width: 0,
        height: 0,
        source: "imported",
        durationMs: 60_000,
      }),
    ),
  );

  open.attachment.demand(VIDEO_HASH);
  open.attachment.demand(AUDIO_HASH);
  await settle();
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(open.editor.graph.images.has(VIDEO_HASH)).toBe(false);
  expect(open.editor.graph.images.has(AUDIO_HASH)).toBe(false);

  // ensure() on video/audio never triggers a fetch either.
  await expect(open.attachment.ensure([VIDEO_HASH])).rejects.toThrow();
  await expect(open.attachment.ensure([AUDIO_HASH])).rejects.toThrow();
  expect(fetchImpl).not.toHaveBeenCalled();

  // Normal image hydration on the same replica still works.
  open.attachment.demand(HASH);
  await settle();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(open.editor.graph.images.get(HASH)).toEqual(PNG);

  // Session media pixel/size hints ignore non-image records so videos never inflate image preview budgets.
  const sessionMedia = createSessionMedia(
    { media: open.owner, accountKey: "acct-1" },
    {
      projectId: PROJECT,
      getProject: () => open!.project,
      getEditor: () => open!.editor,
      getEpoch: () => 1,
      isCurrent: () => true,
    },
  );
  expect(sessionMedia.replicaOptions.imagePixels?.(VIDEO_HASH)).toBeUndefined();
  expect(sessionMedia.replicaOptions.imageSize?.(VIDEO_HASH)).toBeUndefined();
  expect(sessionMedia.replicaOptions.imageSize?.(AUDIO_HASH)).toBeUndefined();
  expect(sessionMedia.replicaOptions.imageSize?.(HASH)).toEqual({ bytes: PNG.length, pixels: 1 });
});

test("studioMediaDerivedSource and fetchDerivedMediaImage enforce allow-list and never fetch video bytes", async () => {
  expect(studioMediaDerivedSource(PROJECT, VIDEO_HASH, "poster-v1.jpg")).toBe(
    `exec-studio://${PROJECT}/derived/${VIDEO_HASH}/poster-v1.jpg`,
  );
  expect(studioMediaDerivedSource(PROJECT, AUDIO_HASH, "peaks-v1.png")).toBe(
    `exec-studio://${PROJECT}/derived/${AUDIO_HASH}/peaks-v1.png`,
  );
  expect(studioMediaDerivedSource(PROJECT, VIDEO_HASH, "poster-v1.jpg.part" as never)).toBeNull();
  expect(studioMediaDerivedSource(PROJECT, VIDEO_HASH, "../secret" as never)).toBeNull();
  expect(studioMediaDerivedSource("not-a-project", VIDEO_HASH, "poster-v1.jpg")).toBeNull();

  const okFetch = vi.fn(
    async () =>
      new Response(PNG, {
        status: 200,
        headers: { "Content-Type": "image/png", "Content-Length": String(PNG.length) },
      }),
  ) as unknown as typeof fetch;
  const controller = new AbortController();
  const bytes = await fetchDerivedMediaImage(
    { projectId: PROJECT, hash: AUDIO_HASH, file: "peaks-v1.png", signal: controller.signal },
    okFetch,
  );
  expect(bytes).toEqual(PNG);
  expect(okFetch).toHaveBeenCalledWith(
    `exec-studio://${PROJECT}/derived/${AUDIO_HASH}/peaks-v1.png`,
    expect.objectContaining({ method: "GET", cache: "no-store", signal: controller.signal }),
  );
  await expect(
    fetchDerivedMediaImage(
      { projectId: PROJECT, hash: VIDEO_HASH, file: "proxy-v1.mp4" as never, signal: controller.signal },
      okFetch,
    ),
  ).rejects.toThrow();
  expect(typeof studioMediaDeriveStatus).toBe("function");
});
