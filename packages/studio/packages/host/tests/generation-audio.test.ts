import { createOrigin } from "@exec-studio/sync";
import { computeImageHash, derivedFillKey } from "@exec-studio/scene-graph";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { recoverInterrupted } from "../src/ops/generation-recovery";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;

async function registerAudioBlob(fx: Fx, ext: "mp3" | "wav" = "mp3", seed = 7) {
  const bytes = new Uint8Array([seed, 11, 22, 33, 44, 55]);
  const hash = computeImageHash(bytes);
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, "media", hash.slice(0, 2), `${hash}.${ext}`), bytes);
  await fx.call("media.register", {
    kind: "audio", hash, ext, mime: ext === "mp3" ? "audio/mpeg" : "audio/wav",
    bytes: bytes.byteLength, width: 0, height: 0, source: "generated",
    durationMs: 60_080, hasAudio: true, codec: ext,
  });
  return hash;
}

describe("Studio host per-kind generation settings and audio generation (SL10)", () => {
  it("reads and writes per-kind media_settings without clobbering other kinds", async () => {
    const fx = await hostFixture();
    await fx.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "media_settings", mediaKind: "music", model: "openrouter:google/lyria-3-pro-preview", params: { length_s: 45, instrumental: true } },
    });
    await fx.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "media_settings", mediaKind: "voice", model: "openrouter:google/gemini-3.8-flash-tts", params: { voice: "Kore", speed: 1.15, instructions: "Warm studio tone" } },
    });
    await fx.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "image_settings", model: "openrouter:google/gemini-3-pro-image", params: { resolution: "2K", aspect_ratio: "16:9" } },
    });

    expect(await fx.call("generation.settings", { kind: "music" })).toEqual({
      model: "openrouter:google/lyria-3-pro-preview",
      params: { length_s: 45, instrumental: true },
    });
    expect(await fx.call("generation.settings", { kind: "voice" })).toEqual({
      model: "openrouter:google/gemini-3.8-flash-tts",
      params: { voice: "Kore", speed: 1.15, instructions: "Warm studio tone" },
    });
    expect(await fx.call("generation.settings")).toEqual({
      model: "openrouter:google/gemini-3-pro-image",
      params: { resolution: "2K", aspect_ratio: "16:9" },
    });
  });

  it("reads legacy flat image-only settings as models.image without rewriting the document", async () => {
    const fx = await hostFixture();
    fx.session.binding.transact(createOrigin({ actor: "system:test", label: "legacy fixture" }), () => {
      fx.session.project.settings.delete("models");
      fx.session.project.settings.set("model", "openrouter:legacy/image-v1");
      fx.session.project.settings.set("params", { resolution: "2K", aspect_ratio: "9:16" });
    });
    const beforeBytes = Buffer.from(Y.encodeStateAsUpdate(fx.session.project.doc)).toString("base64");

    expect(await fx.call("generation.settings")).toEqual({
      model: "openrouter:legacy/image-v1",
      params: { resolution: "2K", aspect_ratio: "9:16" },
    });
    expect(await fx.call("generation.settings", { kind: "music" })).toEqual({});
    expect(fx.session.project.settings.get("models")).toBeUndefined();
    expect(Buffer.from(Y.encodeStateAsUpdate(fx.session.project.doc)).toString("base64")).toBe(beforeBytes);
  });

  it("tracks person-set chips per kind in session memory without mutating Yjs history", async () => {
    const fx = await hostFixture();
    const beforeBytes = Buffer.from(Y.encodeStateAsUpdate(fx.session.project.doc)).toString("base64");

    await fx.call("generation.chips", {
      clientId: "client-a",
      kind: "music",
      model: "openrouter:google/lyria-3-clip-preview",
      params: { length_s: 30, instrumental: true },
      setByPerson: ["instrumental"],
    });

    expect(await fx.call("generation.settings", { kind: "music" })).toEqual({
      personModel: "openrouter:google/lyria-3-clip-preview",
      personParams: { length_s: 30, instrumental: true },
      setByPerson: ["instrumental"],
    });
    expect(Buffer.from(Y.encodeStateAsUpdate(fx.session.project.doc)).toString("base64")).toBe(beforeBytes);
    expect(fx.session.personHistory.state("client-a").canUndo).toBe(false);
  });

  it("rejects audio generation without timeline placement", async () => {
    const fx = await hostFixture();
    const before = Y.encodeStateAsUpdate(fx.session.project.doc);
    await expect(fx.call("generation.begin", {
      generationId: "gen_missing_timeline",
      actor: "person:test",
      clientId: "client-a",
      request: { kind: "music", prompt: "Driving synthwave pulse" },
    })).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(Y.encodeStateAsUpdate(fx.session.project.doc)).toEqual(before);
  });

  it("settles a legacy pending audio rectangle and identifies the existing node in status", async () => {
    const fx = await hostFixture();
    const graph = fx.session.editor.graph;
    const node = graph.createNode("RECTANGLE", fx.session.editor.state.currentPageId, {
      name: "Driving synthwave pulse · generating",
      width: 320,
      height: 96,
      cornerRadius: 12,
      media: { kind: "audio", pending: true },
    });
    const nodeId = node.id;
    fx.session.binding.transact(createOrigin({ actor: "system:test", label: "Legacy generation" }), () => {
      fx.session.project.generations.set("gen_music_1", new Y.Map<unknown>([
        ["actor", "person:test"],
        ["clientId", "client-a"],
        ["kind", "music"],
        ["state", "pending"],
        ["total", 1],
        ["placement", { mode: "free", placeholders: [nodeId] }],
        ["request", { kind: "music", prompt: "Driving synthwave pulse", count: 1, refs: [], mode: "create" }],
      ]));
    });

    const pendingStatus = (await fx.call("generation.status", { generationId: "gen_music_1" })) as Record<string, unknown>;
    expect(pendingStatus).toMatchObject({ kind: "music", state: "pending", done: 0, total: 1, items: [{ node: nodeId, state: "pending" }] });
    expect(typeof pendingStatus.elapsedS).toBe("number");

    const hash = await registerAudioBlob(fx, "mp3", 9);
    await fx.call("generation.complete", {
      generationId: "gen_music_1",
      outputs: [{ kind: "audio", hash, ext: "mp3", durationMs: 60_080, trimOutMs: 15_000, fadeOutMs: 1_000 }],
    });

    const readyNode = fx.session.editor.graph.getNode(nodeId)!;
    expect(readyNode.cornerRadius).toBe(12);
    expect(readyNode.media).toEqual({
      kind: "audio", hash, ext: "mp3", durationMs: 60_080, trimOutMs: 15_000, fadeOutMs: 1_000, hasAudio: true, width: 320, height: 96,
    });
    expect(readyNode.fills.some((fill) => fill.type === "IMAGE" && fill.imageHash === derivedFillKey(hash, "audio"))).toBe(true);
    expect(await fx.call("generation.status", { generationId: "gen_music_1" })).toMatchObject({
      kind: "music", state: "done", done: 1, total: 1, nodeIds: [nodeId], items: [{ node: nodeId, state: "done" }],
    });
  });

  it("retains gateway jobId on failure after payment while explicit retry creates a new generationId", async () => {
    const fx = await hostFixture();
    const begun = (await fx.call("generation.begin", {
      generationId: "gen_voice_1",
      actor: "person:test",
      clientId: "client-a",
      request: {
        kind: "voice",
        text: "Welcome to Exec Canvas Video.",
        model: "openrouter:google/gemini-3.8-flash-tts",
        params: { voice: "Kore", speed: 1 },
        place: { start: 0 },
      },
    })) as { placeholders: string[]; clip: string };

    expect(begun.placeholders).toEqual([]);
    await fx.call("generation.fail", {
      generationId: "gen_voice_1",
      code: "stream_interrupted",
      message: "Audio download stopped before finishing.",
      jobId: "gw_audio_99",
    });

    const failedRecord = fx.session.project.generations.get("gen_voice_1")!;
    expect(failedRecord.get("state")).toBe("failed");
    expect(failedRecord.get("jobId")).toBe("gw_audio_99");
    expect(await fx.call("timeline.read")).toMatchObject({
      clips: [{ id: begun.clip, failed: true, src: null }],
      pending: [],
    });

    const source = (await fx.call("generation.retry_source", { generationId: "gen_voice_1" })) as {
      request: Record<string, unknown>;
      total: number;
    };
    expect(source.total).toBe(1);
    expect(source.request.kind).toBe("voice");

    const timeline = (await fx.call("timeline.read")) as { tracks: Array<{ id: string }> };
    const lockTrack = (locked: boolean) => fx.call("timeline.edit", {
      actor: "person:test", clientId: "client-a",
      ops: [{ op: "track_set", id: timeline.tracks[0]!.id, locked }],
    });
    await lockTrack(true);
    await expect(fx.call("generation.begin", {
      generationId: "gen_voice_2",
      retryOf: "gen_voice_1",
      actor: "person:test",
      clientId: "client-a",
    })).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(fx.session.project.generations.has("gen_voice_2")).toBe(false);
    await lockTrack(false);

    const retried = (await fx.call("generation.begin", {
      generationId: "gen_voice_2",
      retryOf: "gen_voice_1",
      actor: "person:test",
      clientId: "client-a",
    })) as { placeholders: string[]; clip: string };

    expect(retried).toMatchObject({ placeholders: [], clip: begun.clip });
    expect(await fx.call("timeline.read")).toMatchObject({
      pending: [{ clip: begun.clip, generation: "gen_voice_2" }],
      clips: [{ id: begun.clip, pending: "gen_voice_2", src: null }],
    });
    expect(fx.session.project.generations.get("gen_voice_1")?.get("jobId")).toBe("gw_audio_99");
    expect(fx.session.project.generations.get("gen_voice_2")?.get("retryOf")).toBe("gen_voice_1");

    expect(recoverInterrupted(fx.session)).toBe(1);
    expect(await fx.call("timeline.read")).toMatchObject({
      clips: [{ id: begun.clip, failed: true, src: null }],
      pending: [],
    });
    expect(await fx.call("generation.status", { generationId: "gen_voice_2" })).toMatchObject({
      state: "failed",
      error: { code: "interrupted", message: "Voice generation was interrupted. Try again." },
      clip: begun.clip,
    });
  });

  it("cancels pending audio generation and removes its timeline clip on run.undo", async () => {
    const fx = await hostFixture();
    await fx.call("run.begin", { runId: "run_audio_1", actor: "agent:run_audio_1" });
    const begun = (await fx.call("generation.begin", {
      generationId: "gen_sfx_1",
      actor: "agent:run_audio_1",
      runId: "run_audio_1",
      request: {
        kind: "sfx",
        prompt: "Crisp glass chime",
        model: "openrouter:google/lyria-3-clip-preview",
        params: { length_s: 30, instrumental: true },
        place: { start: 0 },
      },
    })) as { placeholders: string[]; clip: string };

    expect(begun.placeholders).toEqual([]);
    expect(await fx.call("timeline.read")).toMatchObject({
      pending: [{ clip: begun.clip, generation: "gen_sfx_1" }],
    });

    const undone = await fx.call("run.undo", { runId: "run_audio_1" });
    expect(undone).toMatchObject({ cancelledGenerations: 1 });
    expect(await fx.call("timeline.read")).toMatchObject({ tracks: [], clips: [], pending: [] });
    expect(fx.session.project.generations.get("gen_sfx_1")?.get("state")).toBe("cancelled");
  });
});
