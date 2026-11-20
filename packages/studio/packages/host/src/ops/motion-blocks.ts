import { BLOCK_FAMILIES, listBlocks } from "exec-video/blocks";
import * as v from "valibot";
import { HostError } from "../errors";
import { finite } from "../schema";

const motionBlocksSchema = v.strictObject({
  family: v.optional(v.picklist(BLOCK_FAMILIES)),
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
  const rows = listBlocks({
    ...(family !== undefined ? { family } : {}),
    ...(query !== undefined ? { query } : {}),
    limit: limit ?? 50,
  });

  return {
    blocks: rows.slice(0, 50).map((meta) => ({
      id: meta.id,
      name: meta.name,
      family: meta.family,
      blurb: meta.blurb,
      default_ms: meta.defaultMs,
      min_ms: meta.minMs,
      max_ms: meta.maxMs,
      scope: meta.scope,
      params: meta.params,
      aspects: meta.aspects,
    })),
  };
}
