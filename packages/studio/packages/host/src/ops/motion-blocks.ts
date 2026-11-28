import { BLOCK_FAMILIES, listBlocks } from "exec-video/blocks";
import * as v from "valibot";
import { HostError } from "../errors";
import { finite } from "../schema";

const SCENE3D_PRESET_ROWS = [
  { id: "product-orbit", name: "Product orbit", family: "3d", blurb: "Textured GLB hero device on an anodized pedestal with an orbiting camera and studio rim lighting.", default_ms: 5000, min_ms: 1000, max_ms: 30000, scope: "full", params: [], aspects: ["16:9", "9:16", "1:1"] },
  { id: "cards-in-depth", name: "Cards in depth", family: "3d", blurb: "Three layered glass and anodized UI cards fanning out in 3D space before settling flat for a 2D match-cut.", default_ms: 4000, min_ms: 1000, max_ms: 30000, scope: "overlay", params: [], aspects: ["16:9", "9:16", "1:1"] },
  { id: "audio-pulse", name: "Audio pulse", family: "3d", blurb: "Deterministic seeded 3D particle ring with emissive and scale accents driven by a linked timeline soundtrack.", default_ms: 5000, min_ms: 1000, max_ms: 30000, scope: "full", params: [], aspects: ["16:9", "9:16", "1:1"] },
] as const;

const motionBlocksSchema = v.strictObject({
  family: v.optional(v.picklist([...BLOCK_FAMILIES, "3d"])),
  query: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(256))),
  limit: v.optional(v.pipe(finite, v.integer(), v.minValue(1), v.maxValue(50))),
});

export function executeMotionBlocksTool(
  rawArgs: Record<string, unknown>,
  expectDoor?: "read" | "write",
): unknown {
  if (expectDoor === "write") {
    throw new HostError("invalid_arguments", "This tool only reads. Use canvas_call.");
  }
  if (Object.hasOwn(rawArgs, "path") || Object.hasOwn(rawArgs, "url")) {
    throw new HostError("invalid_arguments", "Canvas tool arguments are invalid.");
  }
  const parsed = v.safeParse(motionBlocksSchema, rawArgs);
  if (!parsed.success) {
    throw new HostError("invalid_arguments", "Canvas tool arguments are invalid.");
  }
  const { family, query, limit } = parsed.output;
  const cap = limit ?? 50;
  const q = query?.trim().toLowerCase();
  const matchPreset = SCENE3D_PRESET_ROWS.filter((p) => !q || p.id.includes(q) || p.name.toLowerCase().includes(q) || p.blurb.toLowerCase().includes(q));
  if (family === "3d") return { blocks: matchPreset.slice(0, cap) };
  const rows2d = listBlocks({
    ...(family !== undefined ? { family } : {}),
    ...(query !== undefined ? { query } : {}),
    limit: cap,
  }).map((meta) => ({
    id: meta.id, name: meta.name, family: meta.family, blurb: meta.blurb,
    default_ms: meta.defaultMs, min_ms: meta.minMs, max_ms: meta.maxMs,
    scope: meta.scope, params: meta.params, aspects: meta.aspects,
  }));
  return { blocks: (family === undefined ? [...rows2d, ...matchPreset] : rows2d).slice(0, cap) };
}
