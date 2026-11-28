import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mediaRelativePath } from "@exec-studio/project";
import { computeImageHash } from "@exec-studio/scene-graph";
import type { SourceRef } from "exec-video/model";
import type { Scene3D } from "exec-video/scene3d";
import type { HostRuntime } from "../src";

export interface TestFixture { projectDir: string; projectId: string; runtime: HostRuntime; call: (op: string, args?: Record<string, unknown>) => Promise<unknown> }

export const SIMPLE_2D_HTML = `<template><style>#root { position: absolute; inset: 0; } #t { color: #ffffff; }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><h1 id="t">Intro</h1></div>
  <script>const tl = gsap.timeline({ paused: true }); document.querySelector('#t').textContent = ExecKit.param('title', 'Intro'); tl.to('#t', { opacity: 1, duration: 0.4 }, 0); window.__timelines["$ID"] = tl;</script></template>`;

export const BASE_SCENE_3D = {
  version: 1, rendererAbi: "motion3d-v1", durationMs: 4000, seed: 4242,
  environment: { background: "#0d1017", exposure: 1.1, toneMapping: "aces" },
  camera: { kind: "perspective", fovDeg: 38, near: 0.1, far: 100, position: [2.2, 0.7, 2.8], target: [0, 0, 0], up: [0, 1, 0], rollDeg: 0 },
  lights: [{ id: "light-key", name: "Warm key", kind: "directional", color: "#fff1e0", intensity: 2.2, position: [3, 4, 4], target: [0, 0, 0] }],
  materials: [{ id: "mat-accent", name: "Accent halo", preset: "glossy", color: "#4f8cff", opacity: 1, roughness: 0.2, metalness: 0.35, emissive: "#3b82f6", emissiveIntensity: 0.6 }],
  nodes: [
    { id: "accent-ring", name: "Accent ring", parentId: null, visible: true, kind: "primitive", shape: "torus", size: [2, 0.15, 2], position: [0, -0.5, 0], rotation: [90, 0, 0], scale: [1, 1, 1], materialId: "mat-accent" },
    { id: "hero-device", name: "Hero device", parentId: null, visible: true, kind: "glb", modelAssetKey: "device", clipIndex: null, clipMode: "clamp", clipSpeed: 1, position: [0, 0, 0], rotation: [0, -20, 0], scale: [1, 1, 1] },
  ],
  channels: [{ id: "ch-cam-pos", targetKind: "camera", targetId: "camera", property: "position", keyframes: [{ at: 0, ease: "linear", value: [2.2, 0.7, 2.8] }, { at: 10000, ease: "ease-out", value: [0, 0.2, 3.2] }] }],
  paramBindings: [{ paramKey: "accentColor", targetKind: "material", targetId: "mat-accent", property: "color" }],
  cues: [{ id: "cue-reveal", name: "Reveal", atTick: 2500 }, { id: "cue-settle", name: "Settle", atTick: 7500 }],
  audioBinding: null,
};

export function buildMinimalGlb(): Buffer {
  const bin = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const gltf = {
    asset: { version: "2.0" }, buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }],
  };
  const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8"), pad = (4 - (jsonRaw.length % 4)) % 4;
  const json = pad ? Buffer.concat([jsonRaw, Buffer.alloc(pad, 0x20)]) : jsonRaw;
  const hdr = Buffer.alloc(20), binHdr = Buffer.alloc(8);
  hdr.writeUInt32LE(0x46546c67, 0); hdr.writeUInt32LE(2, 4); hdr.writeUInt32LE(28 + json.length + bin.length, 8);
  hdr.writeUInt32LE(json.length, 12); hdr.writeUInt32LE(0x4e4f534a, 16);
  binHdr.writeUInt32LE(bin.length, 0); binHdr.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([hdr, json, binHdr, bin]);
}

export async function writeGlb(fx: TestFixture, bytes: Buffer) {
  const hash = computeImageHash(bytes), rel = `media/${hash.slice(0, 2)}/${hash}.glb`;
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, rel), bytes);
  return { hash, bytes: bytes.length, rel };
}

export async function registerAudio(fx: TestFixture, label: string, withPeaks = false) {
  const bytes = Buffer.from(label), hash = createHash("sha1").update(bytes).digest("hex"), file = mediaRelativePath(hash, "m4a");
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, file), bytes);
  await fx.call("media.register", { kind: "audio", hash, ext: "m4a", bytes: bytes.length, source: "generated", mime: "audio/mp4", durationMs: 10_000, hasAudio: true });
  if (withPeaks) {
    const derivedDir = join(fx.projectDir, "media", "derived", hash);
    await mkdir(derivedDir, { recursive: true });
    await writeFile(join(derivedDir, "peaks-v1.bin"), Uint8Array.from({ length: 500 }, (_, i) => ((i % 8) + 1) * 28));
  }
  return { hash, ext: "m4a" as const, bytes, file };
}

export async function stageDir(root: string) {
  const stageDirectory = join(root, randomUUID()), token = randomUUID();
  await mkdir(stageDirectory); await writeFile(join(stageDirectory, ".studio-duplicate-lease"), token);
  return { stageDirectory, stageLease: { token } };
}
export const writeMotion = <T = unknown>(fx: TestFixture, args: Record<string, unknown>) => fx.call("tool.call", { actor: "agent:mcp:test", tool: "video_motion_write", args }) as Promise<T>;
export const editTl = <T = unknown>(fx: TestFixture, ops: readonly unknown[]) => fx.call("timeline.edit", { clientId: "client-a", actor: "person:test", ops }) as Promise<T>;
export const readMotion3D = (fx: TestFixture, clip: string, projectId?: string) => fx.runtime.dispatch("tool.call", {
  projectId: projectId ?? fx.projectId, actor: "agent:mcp:test", tool: "video_timeline_read", args: { clip, source: true },
}) as Promise<{ motion: { clip: string; kind: string; renderer_abi: string; version: string; revision: number; source_hash: string; shared_clip_ids?: string[]; scene3d: Scene3D; assets: Record<string, SourceRef>; cues: unknown[]; audio_binding: Record<string, unknown> | null } }>;
