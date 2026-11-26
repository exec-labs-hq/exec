import * as v from "valibot";
import { defineTool, type ToolDef } from "@exec-studio/core/tools";

const finite = v.pipe(v.number(), v.finite());
const paramScalar = v.union([v.string(), finite, v.boolean()]);
const paramType = v.picklist(["text", "color", "number", "enum", "image", "font", "bool"]);

export const paramDefSchema = v.strictObject({
  key: v.pipe(v.string(), v.minLength(1), v.maxLength(64), v.regex(/^[a-zA-Z_][a-zA-Z0-9_-]*$/)),
  type: paramType,
  label: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  default: paramScalar,
  min: v.optional(finite),
  max: v.optional(finite),
  options: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(128))), v.minLength(1), v.maxLength(64))),
});

export const motionParamsTool = defineTool({
  name: "motion_params",
  description: "Update a motion clip's declared parameter definitions and values as one undoable step.",
  execution: { kind: "sync", mutation: "document" },
  input: v.strictObject({
    clip: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    defs: v.optional(v.pipe(v.array(paramDefSchema), v.maxLength(64))),
    values: v.optional(v.record(v.pipe(v.string(), v.minLength(1), v.maxLength(64)), paramScalar)),
  }),
  execute: () => ({}),
});

export const motionTools: readonly ToolDef[] = [motionParamsTool];
