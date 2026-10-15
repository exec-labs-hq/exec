import * as v from "valibot";
import { defineTool } from "@exec-studio/core/tools";
import { executeCopied } from "./copied";
import { hasFields, id } from "./primitives";
import { layoutEntries, nodeProps } from "./update-schema";

const updateFields = [
  "x",
  "y",
  "width",
  "height",
  "opacity",
  "corner_radius",
  "visible",
  "text",
  "text_direction",
  "font_size",
  "font_weight",
  "name",
  "flow_direction",
] as const;
const layoutFields = Object.keys(layoutEntries).filter(
  (field) => field !== "flow_direction",
);
const batchFields = [
  "sizing_horizontal",
  "sizing_vertical",
  "grow",
  "auto_resize",
] as const;

function fields(props: Record<string, unknown>, keys: readonly string[]) {
  return Object.fromEntries(
    keys
      .filter((key) => props[key] !== undefined)
      .map((key) => [key, props[key]]),
  );
}

export const updateCanvasNodes = defineTool({
  name: "update_canvas_nodes",
  description:
    "Apply bounded node updates in input order as one canvas action.",
  execution: { kind: "sync", mutation: "document" },
  input: v.strictObject({
    updates: v.pipe(
      v.array(v.strictObject({ id, props: nodeProps })),
      v.minLength(1),
      v.maxLength(100),
    ),
  }),
  execute: (figma, { updates }) => {
    for (const { id, props } of updates) {
      const update = fields(props, updateFields);
      const layout = fields(props, layoutFields);
      const batch = fields(props, batchFields);
      if (hasFields(update))
        executeCopied(figma, "update_node", { id, ...update });
      if (hasFields(layout))
        executeCopied(figma, "set_layout", { id, ...layout });
      if (hasFields(batch))
        executeCopied(figma, "batch_update", {
          operations: JSON.stringify([{ id, props: batch }]),
        });
    }
    return { updated: updates.length };
  },
});
