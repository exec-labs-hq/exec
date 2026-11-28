import { computeImageHash } from "@exec-studio/scene-graph";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hostFixture } from "./fixtures";
import { loadSession } from "../src/session";

const image = { kind: "image", prompt: "A red sphere in a matte black studio", assetOnly: true };
const music = { kind: "music", prompt: "A quiet score with a lifted ending", assetOnly: true };
const claim = { key: "a".repeat(64), fingerprint: "b".repeat(64) };
type Fx = Awaited<ReturnType<typeof hostFixture>>;

function begin(fx: Fx, generationId: string, request = image, assetClaim = claim) {
  return fx.call("generation.begin", {
    generationId, request, assetClaim, actor: "person:test", clientId: "client-a",
  });
}

async function register(fx: Fx, ext: "png" | "mp3") {
  const bytes = Buffer.from([1, 3, 5, ext === "png" ? 7 : 9]);
  const hash = computeImageHash(bytes);
  const folder = join(fx.projectDir, "media", hash.slice(0, 2));
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, hash + "." + ext), bytes);
  await fx.call("media.register", {
    hash, ext, bytes: bytes.length, source: "generated",
    ...(ext === "png"
      ? { mime: "image/png", width: 640, height: 400 }
      : { kind: "audio", mime: "audio/mpeg", width: 0, height: 0, durationMs: 1710, hasAudio: true }),
  });
  return hash;
}

describe("project-scoped video asset generation", () => {
  it("claims once, persists the claim ahead of effects, and rejects a key reused for a different request", async () => {
    const fx = await hostFixture();
    const initialNodes = [...fx.session.editor.graph.nodes.keys()];
    expect(await fx.call("generation.asset_replay", { assetClaim: claim })).toEqual({});
    const attempted = await Promise.all([
      begin(fx, "gen_first"),
      begin(fx, "gen_duplicate"),
    ]);
    expect(attempted).toEqual([
      { placeholders: [], refs: [], filled: [] },
      { replay: "gen_first" },
    ]);
    expect(await fx.call("generation.asset_replay", { assetClaim: claim })).toEqual({ replay: "gen_first" });
    const history = await readFile(join(fx.wiringDir, "local", "pending.jsonl"), "utf8");
    expect(history).toContain('"assetRequestKey"');
    expect(history).toContain('"id":"gen_first"');
    await expect(begin(fx, "gen_conflict", music, { ...claim, fingerprint: "c".repeat(64) }))
      .rejects.toMatchObject({ code: "generation_request_conflict" });
    expect([...fx.session.editor.graph.nodes.keys()]).toEqual(initialNodes);
    expect(await fx.call("timeline.read")).toMatchObject({ clips: [], pending: [] });
    await expect(fx.call("generation.retry_source", { generationId: "gen_first" })).rejects.toMatchObject({ code: "conflict" });
  });

  it("keeps generated images and audio available after reopen, independent of timeline placement", async () => {
    const fx = await hostFixture();
    const imageHash = await register(fx, "png");
    const audioHash = await register(fx, "mp3");
    const musicClaim = { ...claim, key: "d".repeat(64) };
    await begin(fx, "gen_image", image);
    await begin(fx, "gen_music", music, musicClaim);

    const imageOutput = { hash: imageHash, ext: "png", width: 640, height: 400 };
    const audioOutput = { kind: "audio", hash: audioHash, ext: "mp3", durationMs: 1710 };
    await expect(fx.call("generation.complete", {
      generationId: "gen_image", outputs: [audioOutput],
    })).rejects.toMatchObject({ code: "invalid_arguments" });
    await fx.call("generation.complete", { generationId: "gen_image", outputs: [imageOutput] });
    await fx.call("generation.complete", { generationId: "gen_music", outputs: [audioOutput] });
    expect(await fx.call("timeline.read")).toMatchObject({ clips: [], pending: [] });
    await fx.call("project.close", { clientId: "client-a" });
    await fx.runtime.dispatch("project.open", {
      projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir,
      clientId: "client-a", actor: "person:test",
    });
    expect(await fx.call("generation.status", { generationId: "gen_image" })).toMatchObject({
      state: "done", kind: "image", items: [],
      assets: [{ ...imageOutput, mime: "image/png" }],
    });
    expect(await fx.call("generation.status", { generationId: "gen_music" })).toMatchObject({
      state: "done", kind: "music", items: [],
      assets: [{ hash: audioHash, ext: "mp3", durationMs: 1710, mime: "audio/mpeg" }],
    });
    expect(await begin(fx, "gen_music_again", music, musicClaim)).toEqual({ replay: "gen_music" });
  });

  it("recovers an interrupted claim under its original request ID", async () => {
    const fx = await hostFixture();
    await begin(fx, "gen_interrupted");
    const recovered = await loadSession(fx.projectDir, fx.wiringDir, fx.blobDir, () => undefined);
    try {
      expect(recovered.project.generations.get("gen_interrupted")?.get("state")).toBe("failed");
      expect(recovered.project.generations.get("gen_interrupted")?.get("assetRequestKey")).toBe(claim.key);
      expect(recovered.project.generations.get("gen_interrupted")?.get("error"))
        .toMatchObject({ code: "interrupted", message: expect.stringContaining("may have reached the service") });
    } finally {
      await recovered.dispose();
    }
  });

  it("does not admit a request with a placement or an unclaimed paid request", async () => {
    const fx = await hostFixture();
    const request = { ...music, place: { start: 0 } };
    await expect(begin(fx, "gen_unexpected_placement", request)).rejects.toMatchObject({ code: "invalid_arguments" });
    await expect(fx.call("generation.begin", {
      generationId: "gen_missing_claim", request: image, actor: "person:test", clientId: "client-a",
    })).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(fx.session.project.generations.size).toBe(0);
  });
});
