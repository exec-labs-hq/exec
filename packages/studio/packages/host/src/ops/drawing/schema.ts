import * as v from "valibot";
import { MAX_SKETCH_POINTS } from "@exec-studio/core/sketch";
import { finite, id, text } from "../../schema";

const position = v.pipe(finite, v.minValue(-1_000_000), v.maxValue(1_000_000));
const size = v.pipe(finite, v.minValue(0.001), v.maxValue(2_000_000));
const point = v.strictObject({ x: position, y: position });
export const drawingRegion = v.strictObject({ x: position, y: position, width: size, height: size });
const paletteColor = v.nullable(v.pipe(v.string(), v.regex(/^#[a-f\d]{6}$/i)));
const style = v.strictObject({
  stroke: v.optional(paletteColor),
  fill: v.optional(paletteColor),
  stroke_width: v.optional(v.pipe(finite, v.minValue(0.5), v.maxValue(64))),
  stroke_pattern: v.optional(v.picklist(["solid", "dash", "dot"])),
  fill_pattern: v.optional(v.picklist(["solid", "hatch", "crosshatch"])),
  roughness: v.optional(v.pipe(finite, v.minValue(0), v.maxValue(2))),
  arrow_cap: v.optional(v.picklist(["ARROW_LINES", "ARROW_EQUILATERAL"])),
});
const shape = {
  x: v.optional(position), y: v.optional(position),
  width: v.optional(size), height: v.optional(size),
  rotation: v.optional(v.pipe(finite, v.minValue(-360), v.maxValue(360))),
  url: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(2048)))),
  points: v.optional(v.pipe(v.array(point), v.minLength(2), v.maxLength(MAX_SKETCH_POINTS))),
  text: v.optional(v.pipe(v.string(), v.maxLength(2000))),
  style: v.optional(style),
};
const alias = v.pipe(v.string(), v.regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/));
const ids = v.pipe(v.array(id), v.minLength(1), v.maxLength(100));
const operation = v.variant("op", [
  v.strictObject({
    op: v.literal("create"), id: v.optional(alias), ...shape,
    kind: v.picklist(["rectangle", "ellipse", "diamond", "line", "arrow", "freehand", "text", "link"]),
    parent: v.optional(id),
    start_binding: v.optional(id), end_binding: v.optional(id),
  }),
  v.strictObject({
    op: v.literal("update"), id, ...shape,
    start_binding: v.optional(v.nullable(id)), end_binding: v.optional(v.nullable(id)),
  }),
  v.strictObject({ op: v.literal("delete"), ids }),
  v.strictObject({ op: v.literal("duplicate"), ids }),
  v.strictObject({ op: v.literal("ungroup"), ids }),
  v.strictObject({ op: v.literal("group"), ids, id: v.optional(alias) }),
  v.strictObject({ op: v.literal("reorder"), ids, to: v.picklist(["front", "back"]) }),
  v.strictObject({ op: v.literal("title"), title: text }),
  v.strictObject({ op: v.literal("background"), color: paletteColor }),
  v.strictObject({ op: v.literal("clear") }),
]);
export const drawingRequests = {
  "read_drawing": v.strictObject({
    ids: v.optional(ids), region: v.optional(drawingRegion), cursor: v.optional(v.pipe(v.string(), v.maxLength(128))),
    limit: v.optional(v.pipe(finite, v.integer(), v.minValue(1), v.maxValue(50)), 20),
  }),
  "edit_drawing": v.strictObject({
    base_revision: id,
    operations: v.pipe(v.array(operation), v.minLength(1), v.maxLength(100),
      v.check((items) => Buffer.byteLength(JSON.stringify(items)) <= 256 * 1024 &&
        items.reduce((sum, item) => sum + ("points" in item ? item.points?.length ?? 0 : 0), 0) <= 8192)),
  }),
  "drawing_history": v.strictObject({
    base_revision: id, direction: v.picklist(["undo", "redo"]),
  }),
  "checkpoint": v.strictObject({}),
};
export type DrawingOperation = v.InferOutput<typeof operation>;
export type DrawingOp = keyof typeof drawingRequests;
export type DrawingArgs<Op extends DrawingOp> = v.InferOutput<(typeof drawingRequests)[Op]>;
