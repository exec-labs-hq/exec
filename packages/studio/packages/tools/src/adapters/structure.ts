import * as v from "valibot";
import { defineTool } from "@exec-studio/core/tools";
import { canvasFramePreset } from "@exec-studio/core/exec-frame-presets";
import type { FigmaAPI } from "@exec-studio/core/figma-api";
import { executeCopied } from "./copied";
import { finite, id, name, positive } from "./primitives";

/** Space left between a new top-level frame and the content already on the page. */
const FRAME_GAP = 80;

const ids = (minimum: number) =>
  v.pipe(v.array(id), v.minLength(minimum), v.maxLength(100));

function nextFreeX(figma: FigmaAPI): number {
  const children = figma.currentPage.children;
  return children.length
    ? Math.max(...children.map((node) => node.x + node.width)) + FRAME_GAP
    : 0;
}

export const createCanvasFrame = defineTool({
  name: "create_canvas_frame",
  description: "Create a named top-level frame from a preset or explicit size.",
  execution: { kind: "sync", mutation: "document" },
  input: v.strictObject({
    name,
    preset: v.optional(
      v.picklist(["desktop-1440", "laptop-1280", "tablet-834", "iphone-393", "android-412"]),
    ),
    width: v.optional(positive),
    height: v.optional(positive),
    x: v.optional(finite),
    y: v.optional(finite),
  }),
  execute: (figma, args) => {
    const preset = args.preset ? canvasFramePreset(args.preset) : undefined;
    const width = args.width ?? preset?.width;
    const height = args.height ?? preset?.height;
    if (width === undefined || height === undefined)
      throw new Error("A frame needs a preset or a width and height");
    // Without x the frame lands beside existing content instead of on top of it.
    return executeCopied(figma, "create_shape", {
      type: "FRAME",
      name: args.name,
      width,
      height,
      x: args.x ?? nextFreeX(figma),
      y: args.y ?? 0,
    });
  },
});

export const structureCanvasNodes = defineTool({
  name: "structure_canvas_nodes",
  description:
    "Group, ungroup, reparent, clone, delete, rename or move nodes as one canvas action.",
  execution: { kind: "sync", mutation: "document" },
  input: v.strictObject({
    action: v.picklist(["group", "ungroup", "reparent", "clone", "delete", "rename", "move"]),
    ids: ids(1),
    name: v.optional(name),
    parent_id: v.optional(id),
    x: v.optional(finite),
    y: v.optional(finite),
  }),
  execute: (figma, args) => {
    const each = (tool: string, extra: Record<string, unknown> = {}) =>
      args.ids.map((nodeId) => executeCopied(figma, tool, { id: nodeId, ...extra }));
    const need = <T>(value: T | undefined, field: string): T => {
      if (value === undefined) throw new Error(`${args.action} needs ${field}`);
      return value;
    };
    switch (args.action) {
      case "group": {
        if (args.ids.length < 2) throw new Error("group needs at least 2 ids");
        const group = executeCopied(figma, "group_nodes", { ids: args.ids }) as { id: string };
        if (args.name) executeCopied(figma, "rename_node", { id: group.id, name: args.name });
        return { action: "group", results: [group] };
      }
      case "ungroup":
        return { action: "ungroup", results: each("ungroup_node") };
      case "reparent":
        return { action: "reparent", results: each("reparent_node", { parent_id: need(args.parent_id, "parent_id") }) };
      case "clone":
        return { action: "clone", results: each("clone_node") };
      case "delete":
        return { action: "delete", results: each("delete_node") };
      case "rename":
        return { action: "rename", results: each("rename_node", { name: need(args.name, "name") }) };
      case "move":
        return { action: "move", results: each("node_move", { x: need(args.x, "x"), y: need(args.y, "y") }) };
    }
  },
});
