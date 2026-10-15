import * as v from "valibot";
import {
  fill,
  finite,
  nonNegative,
  strokeCap,
  strokeJoin,
  vector,
} from "./paint-validation";

const index = v.pipe(nonNegative, v.integer());
const mirroring = v.picklist(["NONE", "ANGLE", "ANGLE_AND_LENGTH"]);
const winding = v.picklist(["NONZERO", "EVENODD"]);
const networkShape = v.object({
  vertices: v.array(
    v.object({
      x: finite,
      y: finite,
      strokeCap: v.optional(strokeCap),
      strokeJoin: v.optional(strokeJoin),
      cornerRadius: v.optional(nonNegative),
      handleMirroring: v.optional(mirroring),
    }),
  ),
  segments: v.array(
    v.object({
      start: index,
      end: index,
      tangentStart: vector,
      tangentEnd: vector,
    }),
  ),
  regions: v.array(
    v.object({ windingRule: winding, loops: v.array(v.array(index)) }),
  ),
});
export const network = v.pipe(
  networkShape,
  v.check(
    (value) =>
      value.segments.every(
        (segment) =>
          segment.start < value.vertices.length &&
          segment.end < value.vertices.length,
      ) &&
      value.regions.every((region) =>
        region.loops.every((loop) =>
          loop.every((segment) => segment < value.segments.length),
        ),
      ),
  ),
);
export const geometry = v.object({
  windingRule: winding,
  commandsBlob: v.instance(Uint8Array),
  fills: v.optional(v.array(fill)),
  fillStyleId: v.optional(v.string()),
});
export const rect = v.object({
  x: finite,
  y: finite,
  width: nonNegative,
  height: nonNegative,
});
export const derivedGlyph = v.object({
  firstCharacter: v.optional(index),
  commandsBlob: v.instance(Uint8Array),
  x: finite,
  y: finite,
  fontSize: nonNegative,
  rotation: v.optional(finite),
  advance: v.optional(finite),
  scaleX: v.optional(finite),
  scaleY: v.optional(finite),
});
export const textPath = v.object({
  network,
  normalizedSize: vector,
  tValue: finite,
  forward: v.boolean(),
});
