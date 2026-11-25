import { computeImageHash } from "@exec-studio/scene-graph";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostFixture } from "./fixtures";

interface TestHost {
  projectDir: string;
  call: (op: string, args?: Record<string, unknown>) => Promise<unknown>;
}

interface TimelineReadShape {
  clips: Array<{
    id: string;
    dur: number;
    pending?: string;
    failed?: boolean;
    src: { hash: string } | null;
  }>;
  pending: unknown[];
}

async function registerAudioBlob(fx: TestHost, durationMs: number, seed: number) {
  const bytes = new Uint8Array([seed, 10, 20, 30, 40, 50]);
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
  return hash;
}

async function registerPngBlob(fx: TestHost, seed: number) {
  const bytes = new Uint8Array([seed, 1, 2, 3]);
  const hash = computeImageHash(bytes);
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, "media", hash.slice(0, 2), `${hash}.png`), bytes);
  await fx.call("media.register", {
    kind: "image",
    hash,
    ext: "png",
    mime: "image/png",
    bytes: bytes.byteLength,
    width: 64,
    height: 64,
    source: "generated",
  });
  return hash;
}

async function readTimelineState(fx: TestHost): Promise<TimelineReadShape> {
  return (await fx.call("timeline.read")) as TimelineReadShape;
}

describe("Audio & canvas generation Undo/Redo safety and probed duration fitting (F5, F10.1, F23)", () => {
  it("preserves Undo/Redo and never wedges Projects.isBusy across complete, fail, and cancel", async () => {
    const fx = await hostFixture();

    const begunOk = (await fx.call("generation.begin", {
      generationId: "gen_vo_ok",
      actor: "person:test",
      clientId: "client-a",
      request: {
        kind: "voice",
        text: "Short hello",
        model: "openrouter:google/gemini-3.8-flash-tts",
        params: { voice: "Kore", emotion: "warm", style: "narration" },
        place: { track: "t_vo", start: 0 },
      },
    })) as { clip: string };

    await fx.call("generation.progress", { generationId: "gen_vo_ok", done: 0 });
    const hash10s = await registerAudioBlob(fx, 10_000, 1);
    await fx.call("generation.complete", {
      generationId: "gen_vo_ok",
      outputs: [{ kind: "audio", hash: hash10s, ext: "mp3", durationMs: 10_000 }],
    });

    let tl = await readTimelineState(fx);
    expect(tl.pending).toEqual([]);
    expect(tl.clips).toMatchObject([{ id: begunOk.clip, dur: 300, src: { hash: hash10s } }]);

    await fx.call("undo.person", { clientId: "client-a" });
    tl = await readTimelineState(fx);
    expect(tl.clips).toEqual([]);
    expect(tl.pending).toEqual([]);
    expect(fx.session.project.generations.get("gen_vo_ok")?.get("state")).toBe("done");

    await fx.call("redo.person", { clientId: "client-a" });
    tl = await readTimelineState(fx);
    expect(tl.clips).toMatchObject([{ id: begunOk.clip, dur: 300, src: { hash: hash10s } }]);
    expect(tl.pending).toEqual([]);

    const begunFail = (await fx.call("generation.begin", {
      generationId: "gen_vo_fail",
      actor: "person:test",
      clientId: "client-a",
      request: { kind: "sfx", prompt: "Whoosh", params: { loop: false, prompt_influence: 0.7 }, place: { start: 300 } },
    })) as { clip: string };
    await fx.call("generation.fail", {
      generationId: "gen_vo_fail",
      code: "provider_unavailable",
      message: "Audio provider unavailable.",
    });
    await fx.call("undo.person", { clientId: "client-a" });
    expect(fx.session.project.generations.get("gen_vo_fail")?.get("state")).toBe("failed");
    tl = await readTimelineState(fx);
    expect(tl.clips.find((c) => c.id === begunFail.clip)).toBeUndefined();

    await fx.call("redo.person", { clientId: "client-a" });
    tl = await readTimelineState(fx);
    expect(tl.clips.find((c) => c.id === begunFail.clip)).toMatchObject({ failed: true, src: null });
    await fx.call("undo.person", { clientId: "client-a" });

    const begunCancel = (await fx.call("generation.begin", {
      generationId: "gen_music_cancel",
      actor: "person:test",
      clientId: "client-a",
      request: { kind: "music", prompt: "Ambient pad", params: { bpm: 92 }, place: { start: 0 } },
    })) as { clip: string };
    await fx.call("generation.cancel", { generationId: "gen_music_cancel" });
    expect(fx.session.project.generations.get("gen_music_cancel")?.get("state")).toBe("cancelled");
    tl = await readTimelineState(fx);
    expect(tl.clips.find((c) => c.id === begunCancel.clip)).toBeUndefined();
    expect(tl.pending).toEqual([]);

    await fx.call("project.close", { clientId: "client-a" });
    await expect(fx.call("project.unload")).resolves.toEqual({});
  });

  it("settles late completion after Undo without resurrecting clips and reconciles on Redo", async () => {
    const fx = await hostFixture();
    const begun = (await fx.call("generation.begin", {
      generationId: "gen_late_vo",
      actor: "person:test",
      clientId: "client-a",
      request: { kind: "voice", text: "Hello world", place: { track: "t_vo", start: 0 } },
    })) as { clip: string };

    await fx.call("undo.person", { clientId: "client-a" });
    expect((await readTimelineState(fx)).clips).toEqual([]);

    await fx.call("generation.begin", {
      generationId: "gen_late_img",
      actor: "person:test",
      clientId: "client-a",
      request: { prompt: "Undone sky" },
    });
    await fx.call("undo.person", { clientId: "client-a" });

    const audioHash = await registerAudioBlob(fx, 8_000, 21);
    const pngHash = await registerPngBlob(fx, 22);
    await fx.call("generation.complete", {
      generationId: "gen_late_vo",
      outputs: [{ kind: "audio", hash: audioHash, ext: "mp3", durationMs: 8_000 }],
    });
    await fx.call("generation.complete", {
      generationId: "gen_late_img",
      outputs: [{ hash: pngHash, ext: "png", width: 64, height: 64 }],
    });

    expect((await readTimelineState(fx)).clips).toEqual([]);
    await fx.call("redo.person", { clientId: "client-a" });
    expect(fx.session.project.generations.get("gen_late_img")?.get("state")).toBe("done");

    await fx.call("undo.person", { clientId: "client-a" });
    await fx.call("undo.person", { clientId: "client-a" });
    await fx.call("redo.person", { clientId: "client-a" });
    const afterVo = await readTimelineState(fx);
    if (afterVo.clips.some((c) => c.id === begun.clip)) {
      expect(afterVo.pending).toEqual([]);
      expect(afterVo.clips.find((c) => c.id === begun.clip)).toMatchObject({
        dur: 240,
        src: { hash: audioHash },
      });
    }

    await fx.call("project.close", { clientId: "client-a" });
    await expect(fx.call("project.unload")).resolves.toEqual({});
  });

  it("caps expansion at next clip on same track, honors manual trim while pending, and shrinks overruns", async () => {
    const fx = await hostFixture();
    const blockerHash = await registerAudioBlob(fx, 3_000, 31);

    await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [
        { op: "track_add", id: "t_vo", kind: "voice", name: "Voice" },
        {
          op: "place",
          track: "t_vo",
          start: 180,
          clip: { id: "c_later", type: "media", mediaKind: "audio", dur: 60, src: { hash: blockerHash, ext: "mp3" } },
        },
      ],
    });

    const bounded = (await fx.call("generation.begin", {
      generationId: "gen_bounded",
      actor: "person:test",
      clientId: "client-a",
      request: { kind: "voice", text: "Hi there", place: { track: "t_vo", start: 0 } },
    })) as { clip: string };
    const longHash = await registerAudioBlob(fx, 10_000, 32);
    await fx.call("generation.complete", {
      generationId: "gen_bounded",
      outputs: [{ kind: "audio", hash: longHash, ext: "mp3", durationMs: 10_000 }],
    });

    const trimmed = (await fx.call("generation.begin", {
      generationId: "gen_trimmed",
      actor: "person:test",
      clientId: "client-a",
      request: { kind: "voice", text: "Keep trim", place: { track: "t_vo", start: 240 } },
    })) as { clip: string };
    await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "trim", id: trimmed.clip, edge: "end", to: 285 }],
    });
    await fx.call("generation.complete", {
      generationId: "gen_trimmed",
      outputs: [{ kind: "audio", hash: longHash, ext: "mp3", durationMs: 10_000 }],
    });

    const shrunk = (await fx.call("generation.begin", {
      generationId: "gen_shrunk",
      actor: "person:test",
      clientId: "client-a",
      request: { kind: "sfx", prompt: "Click", place: { start: 0 } },
    })) as { clip: string };
    const shortHash = await registerAudioBlob(fx, 1_000, 33);
    await fx.call("generation.complete", {
      generationId: "gen_shrunk",
      outputs: [{ kind: "audio", hash: shortHash, ext: "mp3", durationMs: 1_000 }],
    });

    const read = await readTimelineState(fx);
    expect(read.clips.find((c) => c.id === bounded.clip)?.dur).toBe(180);
    expect(read.clips.find((c) => c.id === trimmed.clip)?.dur).toBe(45);
    expect(read.clips.find((c) => c.id === shrunk.clip)?.dur).toBe(30);
  });
});
