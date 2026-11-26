import { computeImageHash } from "@exec-studio/scene-graph";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostFixture } from "./fixtures";

async function registerAudioBlob(fx: Awaited<ReturnType<typeof hostFixture>>, seed: string, durationMs = 6000) {
  const bytes = Buffer.from(`audio-${seed}`);
  const hash = computeImageHash(bytes);
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, "media", hash.slice(0, 2), `${hash}.mp3`), bytes);
  await fx.call("media.register", {
    kind: "audio",
    hash,
    ext: "mp3",
    mime: "audio/mpeg",
    bytes: bytes.byteLength,
    width: 0,
    height: 0,
    source: "generated",
    durationMs,
    hasAudio: true,
    codec: "mp3",
  });
  return { hash, ext: "mp3" as const, durationMs };
}

describe("SL11 Studio Host: pending audio placement, transcribe captions, and caption set ops", () => {
  it("places a pending timeline audio clip on generation.begin with place and fills it on complete", async () => {
    const fx = await hostFixture();
    await fx.call("timeline.edit", {
      actor: "person:test",
      clientId: "client-a",
      ops: [{ op: "track_add", id: "trk_music", kind: "music", name: "Music" }],
    });

    const nodesBefore = fx.session.editor.graph.nodes.size;
    const begun = (await fx.call("generation.begin", {
      generationId: "gen_hdr_music",
      actor: "person:test",
      clientId: "client-a",
      request: {
        kind: "music",
        prompt: "Warm ambient synth pad",
        model: "openrouter:google/lyria-3-pro-preview",
        params: { length_s: 10 },
        place: { track: "trk_music", start: 45 },
      },
    })) as { placeholders: string[]; clip?: string };

    expect(begun.placeholders).toEqual([]);
    expect(fx.session.editor.graph.nodes.size).toBe(nodesBefore);
    expect(typeof begun.clip).toBe("string");

    const whilePending = (await fx.call("timeline.read", {})) as {
      pending: Array<{ clip: string; generation: string }>;
      clips: Array<{ id: string; track: string; start: number; dur: number; pending?: string; src: unknown }>;
    };
    expect(whilePending.pending).toEqual([{ clip: begun.clip!, generation: "gen_hdr_music" }]);
    const pendingClip = whilePending.clips.find((c) => c.id === begun.clip);
    expect(pendingClip).toMatchObject({
      track: "trk_music",
      start: 45,
      dur: 300,
      pending: "gen_hdr_music",
      src: null,
    });

    const blob = await registerAudioBlob(fx, "hdr-music", 10_000);
    await fx.call("generation.complete", {
      generationId: "gen_hdr_music",
      outputs: [{ kind: "audio", hash: blob.hash, ext: blob.ext, durationMs: 10_000, trimOutMs: 8_000, fadeOutMs: 500 }],
    });

    const settled = (await fx.call("timeline.read", {})) as {
      pending: unknown[];
      clips: Array<{ id: string; pending?: string; src: { hash: string; node?: string } | null }>;
    };
    expect(settled.pending).toEqual([]);
    expect(settled.clips.find((c) => c.id === begun.clip)).toMatchObject({
      dur: 240,
      fadeOutF: 15,
      src: { hash: blob.hash, ext: blob.ext, durationMs: 10_000, hasAudio: true },
    });
    expect(settled.clips.find((c) => c.id === begun.clip)?.src).not.toHaveProperty("node");
    expect(fx.session.editor.graph.nodes.size).toBe(nodesBefore);
    expect(await fx.call("generation.status", { generationId: "gen_hdr_music" })).toMatchObject({
      kind: "music", state: "done", total: 1, done: 1, clip: begun.clip,
    });
    expect(fx.session.project.generations.get("gen_hdr_music")?.get("outputs")).toEqual([blob.hash]);
  });

  it("runs transcribe without placeholder nodes, creates caption track + clip on complete, and reverts on run.undo", async () => {
    const fx = await hostFixture();
    const voiceBlob = await registerAudioBlob(fx, "voice-clip", 4000);

    await fx.call("timeline.edit", {
      actor: "person:test",
      clientId: "client-a",
      ops: [
        { op: "track_add", id: "trk_voice", kind: "voice", name: "Voice" },
        {
          op: "place",
          track: "trk_voice",
          start: 30,
          clip: {
            id: "clip_v1",
            type: "media",
            mediaKind: "audio",
            dur: 120,
            src: { hash: voiceBlob.hash, ext: voiceBlob.ext, durationMs: 4000, hasAudio: true },
          },
        },
      ],
    });

    const nodeCountBefore = fx.session.editor.graph.nodes.size;
    await fx.call("run.begin", { runId: "run_tx_1", actor: "agent:run_tx_1" });

    const begun = (await fx.call("generation.begin", {
      generationId: "gen_tx_1",
      actor: "agent:run_tx_1",
      runId: "run_tx_1",
      request: {
        kind: "transcribe",
        clip: "clip_v1",
        model: "openrouter:openai/whisper-large-v3",
        language: "en",
        to_captions: true,
      },
    })) as {
      placeholders: string[];
      transcribeSource?: { hash: string; ext: string; inMs: number; durationMs: number; speed: number };
    };

    expect(begun.placeholders).toEqual([]);
    expect(fx.session.editor.graph.nodes.size).toBe(nodeCountBefore);
    expect(begun.transcribeSource).toMatchObject({
      hash: voiceBlob.hash,
      ext: "mp3",
      inMs: 0,
      durationMs: 4000,
      speed: 1,
    });

    await fx.call("generation.complete", {
      generationId: "gen_tx_1",
      transcribe: {
        language: "en",
        durationMs: 4000,
        words: [
          { ms: 0, dur: 450, text: "Music" },
          { ms: 500, dur: 400, text: "ducks" },
          { ms: 950, dur: 600, text: "cleanly." },
        ],
      },
    });

    const status = (await fx.call("generation.status", { generationId: "gen_tx_1" })) as {
      kind: string;
      state: string;
      done: number;
      total: number;
      captionClipId?: string;
      words?: Array<{ ms: number; dur: number; text: string }>;
    };
    expect(status).toMatchObject({
      kind: "transcribe",
      state: "done",
      done: 1,
      total: 1,
    });
    expect(typeof status.captionClipId).toBe("string");
    expect(status.words).toHaveLength(3);

    const afterTx = (await fx.call("timeline.read", {})) as {
      tracks: Array<{ id: string; kind: string }>;
      clips: Array<{ id: string; type: string; start: number; dur: number; style?: string; words?: unknown[] }>;
    };
    expect(afterTx.tracks.some((t) => t.kind === "caption")).toBe(true);
    const capClip = afterTx.clips.find((c) => c.id === status.captionClipId);
    expect(capClip).toMatchObject({
      type: "caption",
      start: 30,
      dur: 120,
      style: "pop",
    });
    expect(capClip?.words).toHaveLength(3);

    // Edit caption style, position, scale, and words via timeline.edit set op
    await fx.call("timeline.edit", {
      actor: "person:test",
      clientId: "client-a",
      ops: [
        {
          op: "set",
          id: status.captionClipId!,
          patch: {
            style: "karaoke",
            position: "center",
            scale: 1.2,
            words: [
              { ms: 0, dur: 900, text: "Music ducks" },
              { ms: 950, dur: 600, text: "cleanly." },
            ],
          },
        },
      ],
    });
    const afterSet = (await fx.call("timeline.read", {})) as {
      clips: Array<{ id: string; style?: string; position?: string; scale?: number; words?: unknown[] }>;
    };
    expect(afterSet.clips.find((c) => c.id === status.captionClipId)).toMatchObject({
      style: "karaoke",
      position: "center",
      scale: 1.2,
    });
    expect(afterSet.clips.find((c) => c.id === status.captionClipId)?.words).toHaveLength(2);

    // Person undo reverts person edit; run.undo reverts agent transcribe caption track + clip
    await fx.call("undo.person", { clientId: "client-a" });
    await fx.call("run.undo", { runId: "run_tx_1" });

    const afterUndo = (await fx.call("timeline.read", {})) as {
      tracks: Array<{ id: string; kind: string }>;
      clips: Array<{ id: string; type: string }>;
    };
    expect(afterUndo.tracks.some((t) => t.kind === "caption")).toBe(false);
    expect(afterUndo.clips.some((c) => c.type === "caption")).toBe(false);
  });
});
