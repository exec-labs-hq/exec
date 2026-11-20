import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { derivedFillKey } from "@exec-studio/scene-graph";
import {
  MAX_AUDIO_FILE_BYTES,
  MAX_IMAGE_FILE_BYTES,
  MAX_MEDIA_FILE_BYTES,
  MAX_VIDEO_FILE_BYTES,
} from "../src/media-limits";
import { parseArgs } from "../src/protocol";
import { loadMedia, missingMedia } from "../src/ops/media";
import { validateDocument } from "../src/document-validation";
import { hostFixture } from "./fixtures";

const HASH_VIDEO = "1".repeat(40);
const HASH_AUDIO = "2".repeat(40);
const HASH_DERIVED = "3".repeat(40);

async function writeFixtureBlob(projectDir: string, hash: string, ext: string, bytes: Uint8Array) {
  const dir = join(projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${hash}.${ext}`);
  await writeFile(file, bytes);
  return file;
}

it("validates per-kind byte limits, metadata fields, and derived source in media.register", () => {
  expect(MAX_IMAGE_FILE_BYTES).toBe(MAX_MEDIA_FILE_BYTES);
  expect(MAX_AUDIO_FILE_BYTES).toBe(512 * 1024 * 1024);
  expect(MAX_VIDEO_FILE_BYTES).toBe(8 * 1024 * 1024 * 1024);

  expect(
    parseArgs("media.register", {
      projectId: "cp_test",
      kind: "video",
      hash: HASH_VIDEO,
      ext: "mp4",
      mime: "video/mp4",
      bytes: MAX_VIDEO_FILE_BYTES,
      width: 3840,
      height: 2160,
      source: "imported",
      durationMs: 14_200,
      fps: 29.97,
      hasAudio: true,
      codec: "avc1",
      rotation: 90,
      vfr: true,
      bitrateKbps: 12_500,
    }),
  ).toMatchObject({ kind: "video", ext: "mp4", durationMs: 14_200, rotation: 90, vfr: true });

  expect(
    parseArgs("media.register", {
      projectId: "cp_test",
      kind: "audio",
      hash: HASH_AUDIO,
      ext: "m4a",
      mime: "audio/mp4",
      bytes: MAX_AUDIO_FILE_BYTES,
      source: "imported",
      durationMs: 45_000,
      hasAudio: true,
      codec: "aac",
    }),
  ).toMatchObject({ kind: "audio", ext: "m4a", durationMs: 45_000 });

  expect(
    parseArgs("media.register", {
      projectId: "cp_test",
      kind: "image",
      hash: HASH_DERIVED,
      ext: "jpg",
      mime: "image/jpeg",
      bytes: 12_345,
      width: 480,
      height: 270,
      source: "derived",
    }),
  ).toMatchObject({ kind: "image", source: "derived" });

  expect(() =>
    parseArgs("media.register", {
      projectId: "cp_test",
      kind: "audio",
      hash: HASH_AUDIO,
      ext: "mp3",
      mime: "audio/mpeg",
      bytes: MAX_AUDIO_FILE_BYTES + 1,
      source: "imported",
    }),
  ).toThrow(expect.objectContaining({ code: "invalid_arguments" }));

  expect(() =>
    parseArgs("media.register", {
      projectId: "cp_test",
      kind: "video",
      hash: HASH_VIDEO,
      ext: "mp4",
      mime: "video/mp4",
      bytes: MAX_VIDEO_FILE_BYTES + 1,
      width: 1920,
      height: 1080,
      source: "imported",
    }),
  ).toThrow(expect.objectContaining({ code: "invalid_arguments" }));

  expect(() =>
    parseArgs("media.register", {
      projectId: "cp_test",
      kind: "video",
      hash: HASH_VIDEO,
      ext: "mp4",
      mime: "video/mp4",
      bytes: 1024,
      width: 1920,
      height: 1080,
      source: "imported",
      rotation: 45,
    }),
  ).toThrow(expect.objectContaining({ code: "invalid_arguments" }));
});

it("registers video and audio by stat-only check without loading bytes into editor.graph.images", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;

  const videoBytes = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
  const audioBytes = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]);
  const videoFile = await writeFixtureBlob(fixture.projectDir, HASH_VIDEO, "mp4", videoBytes);
  await writeFixtureBlob(fixture.projectDir, HASH_AUDIO, "mp3", audioBytes);

  await fixture.call("media.register", {
    kind: "video",
    hash: HASH_VIDEO,
    ext: "mp4",
    mime: "video/mp4",
    bytes: videoBytes.length,
    width: 1920,
    height: 1080,
    source: "imported",
    durationMs: 6_000,
    fps: 30,
    hasAudio: true,
    codec: "avc1",
    rotation: 0,
    vfr: false,
  });
  await fixture.call("media.register", {
    kind: "audio",
    hash: HASH_AUDIO,
    ext: "mp3",
    mime: "audio/mpeg",
    bytes: audioBytes.length,
    width: 0,
    height: 0,
    source: "imported",
    durationMs: 12_000,
    hasAudio: true,
    codec: "mp3",
  });

  expect(fixture.session.editor.graph.images.has(HASH_VIDEO)).toBe(false);
  expect(fixture.session.editor.graph.images.has(HASH_AUDIO)).toBe(false);

  const placed = (await fixture.call("media.place", {
    clientId: "client-a",
    actor: "person:test",
    hashes: [HASH_VIDEO, HASH_AUDIO],
  })) as { nodeIds: string[] };
  expect(placed.nodeIds).toHaveLength(2);

  const videoNode = fixture.session.editor.graph.getNode(placed.nodeIds[0]!)!;
  const audioNode = fixture.session.editor.graph.getNode(placed.nodeIds[1]!)!;
  expect(videoNode.type).toBe("RECTANGLE");
  expect(videoNode.media).toEqual({
    kind: "video",
    hash: HASH_VIDEO,
    ext: "mp4",
    durationMs: 6_000,
    fps: 30,
    hasAudio: true,
    width: 1920,
    height: 1080,
  });
  expect(videoNode.fills.some((f) => f.type === "IMAGE" && f.imageHash === derivedFillKey(HASH_VIDEO, "video"))).toBe(
    true,
  );

  expect(audioNode.type).toBe("RECTANGLE");
  expect(audioNode.width).toBe(480);
  expect(audioNode.height).toBe(96);
  expect(audioNode.media).toEqual({
    kind: "audio",
    hash: HASH_AUDIO,
    ext: "mp3",
    durationMs: 12_000,
    hasAudio: true,
    width: 480,
    height: 96,
  });
  expect(audioNode.fills.some((f) => f.type === "IMAGE" && f.imageHash === derivedFillKey(HASH_AUDIO, "audio"))).toBe(
    true,
  );

  fixture.session.binding.flush();
  expect(() => validateDocument(fixture.session.project)).not.toThrow();

  await loadMedia(fixture.session);
  expect(fixture.session.editor.graph.images.has(HASH_VIDEO)).toBe(false);
  expect(fixture.session.editor.graph.images.has(HASH_AUDIO)).toBe(false);

  expect(await missingMedia(fixture.session)).toEqual({ hashes: [] });
  await unlink(videoFile);
  expect(await missingMedia(fixture.session)).toEqual({ hashes: [HASH_VIDEO] });

  // Image-only fill/replace ops refuse video and audio media hashes.
  await expect(
    fixture.call("media.fill", {
      clientId: "client-a",
      actor: "person:test",
      nodeId: videoNode.id,
      hash: HASH_AUDIO,
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
});
