import * as v from "valibot";
import { actor, finite, id } from "./schema";
import { drawingRegion } from "./ops/drawing/schema";

export const screenshotArgs = v.strictObject({
  projectId: id,
  nodeId: v.optional(id),
  pageId: v.optional(id),
  nodeIds: v.optional(v.pipe(v.array(id), v.minLength(1), v.maxLength(100))),
  region: v.optional(drawingRegion),
  actor: v.optional(actor),
  runId: v.optional(id),
  maxSide: v.pipe(finite, v.integer(), v.minValue(1), v.maxValue(2048)),
});
