import * as v from "valibot";
import { defineTool, requireNode } from "@exec-studio/core/tools";
import type { Fill, Stroke } from "@exec-studio/scene-graph";
import { executeCopied } from "./copied";
import { paintEntries } from "./paint-schema";
import { hasFields, id } from "./primitives";

export const setPaints = defineTool({
  name: "set_paints",
  description:
    "Replace supplied paint arrays and set radius or opacity together.",
  execution: { kind: "sync", mutation: "properties" },
  input: v.strictObject({ id, ...paintEntries }),
  execute: (figma, { id, ...args }) => {
    const node = requireNode(figma, id);
    if (!node) throw new Error("Layer was not found");
    if (!hasFields(args)) throw new Error("Provide a paint edit");
    if (args.fills !== undefined) {
      const fills: Fill[] = [];
      for (const entry of args.fills) {
        executeCopied(figma, "set_fill", { id, ...entry });
        fills.push(...node.fills);
      }
      node.fills = fills;
    }
    if (args.strokes !== undefined) {
      const strokes: Stroke[] = [];
      for (const entry of args.strokes) {
        executeCopied(figma, "set_stroke", { id, ...entry });
        strokes.push(...node.strokes);
      }
      node.strokes = strokes;
    }
    if (args.effects !== undefined) {
      node.effects = [];
      for (const entry of args.effects)
        executeCopied(figma, "set_effects", { id, ...entry });
    }
    if (args.radius !== undefined)
      executeCopied(figma, "set_radius", {
        id,
        ...(typeof args.radius === "number"
          ? { radius: args.radius }
          : args.radius),
      });
    if (args.opacity !== undefined)
      executeCopied(figma, "set_opacity", { id, value: args.opacity });
    return { ok: true };
  },
});
