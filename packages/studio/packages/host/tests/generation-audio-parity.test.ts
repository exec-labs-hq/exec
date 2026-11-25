import { computeImageHash } from "@exec-studio/scene-graph";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostFixture } from "./fixtures";

describe("Audio generation Host schema parity (SL10)", () => {
  it("accepts place.start as integer frame or 'end' and resolves a timeline clip reference on voice", async () => {
    const fx = await hostFixture();
    const refMusic = (await fx.call("generation.begin", {
      generationId: "gen_ref_seed",
      actor: "person:test",
      clientId: "client-a",
      request: {
        kind: "music",
        prompt: "Seed voice bed",
        model: "openrouter:google/lyria-3-clip-preview",
        place: { track: "trk_m1", start: "end" },
      },
    })) as { clip: string };

    const bytes = new Uint8Array([9, 11, 22, 33, 44, 55]);
    const refHash = computeImageHash(bytes);
    await mkdir(join(fx.projectDir, "media", refHash.slice(0, 2)), { recursive: true });
    await writeFile(join(fx.projectDir, "media", refHash.slice(0, 2), `${refHash}.aac`), bytes);
    await fx.call("media.register", {
      kind: "audio",
      hash: refHash,
      ext: "aac",
      mime: "audio/aac",
      bytes: bytes.byteLength,
      width: 0,
      height: 0,
      source: "generated",
      durationMs: 4000,
      hasAudio: true,
      codec: "aac",
    });
    await fx.call("generation.complete", {
      generationId: "gen_ref_seed",
      outputs: [{ kind: "audio", hash: refHash, ext: "aac", durationMs: 4000 }],
    });

    const legacyReference = fx.session.editor.graph.createNode("RECTANGLE", fx.session.editor.state.currentPageId, {
      media: { kind: "audio", hash: refHash, ext: "aac", durationMs: 4000, hasAudio: true },
    });
    await expect(fx.call("generation.begin", {
      generationId: "gen_wrong_reference_surface",
      actor: "person:test",
      clientId: "client-a",
      request: {
        kind: "voice", text: "Use this voice.", reference: legacyReference.id, place: { start: 0 },
      },
    })).rejects.toMatchObject({ code: "invalid_arguments" });

    const voiceBegun = (await fx.call("generation.begin", {
      generationId: "gen_voice_ref",
      actor: "person:test",
      clientId: "client-a",
      request: {
        kind: "voice",
        text: "Matching reference voice.",
        model: "openai:gpt-4o-mini-tts",
        reference: refMusic.clip,
        place: { track: "trk_v1", start: 60 },
      },
    })) as { refs: Array<{ hash: string; ext: string; kind: string }> };
    expect(voiceBegun.refs).toEqual([{ hash: refHash, ext: "aac", kind: "audio" }]);

    await expect(
      fx.call("generation.begin", {
        generationId: "gen_bad_start",
        actor: "person:test",
        clientId: "client-a",
        request: {
          kind: "music",
          prompt: "Bad fractional frame",
          model: "openrouter:google/lyria-3-clip-preview",
          place: { start: 1.5 as unknown as number },
        },
      }),
    ).rejects.toThrow();
  });
});
