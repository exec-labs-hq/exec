import * as v from "valibot";
import { defineTool, requireNode } from "@exec-studio/core/tools";
import { executeCopied } from "./copied";
import {
  color,
  finite,
  hasFields,
  id,
  name,
  nonnegative,
  positive,
  text,
} from "./primitives";

export const textStyle = v.strictObject({
  font: v.optional(name),
  size: v.optional(positive),
  weight: v.optional(v.pipe(finite, v.minValue(100), v.maxValue(900))),
  line_height: v.optional(v.nullable(nonnegative)),
  letter_spacing: v.optional(finite),
  align: v.optional(v.picklist(["LEFT", "CENTER", "RIGHT", "JUSTIFIED"])),
  color: v.optional(color),
});

export const setTextStyle = defineTool({
  name: "set_text_style",
  description: "Set text and the supported text styles as one canvas action.",
  execution: { kind: "sync", mutation: "properties" },
  input: v.strictObject({
    id,
    text: v.optional(text),
    style: v.optional(textStyle),
  }),
  execute: (figma, args) => {
    const node = requireNode(figma, args.id);
    if (!node || node.type !== "TEXT") throw new Error("Choose a text layer");
    const style = args.style ?? {};
    if (args.text === undefined && !hasFields(style))
      throw new Error("Provide text or a text style");
    if (args.text !== undefined)
      executeCopied(figma, "set_text", { id: args.id, text: args.text });
    if (style.font !== undefined || style.size !== undefined)
      executeCopied(figma, "set_font", {
        id: args.id,
        ...(style.font !== undefined ? { family: style.font } : {}),
        ...(style.size !== undefined ? { size: style.size } : {}),
      });
    if (style.weight !== undefined)
      executeCopied(figma, "update_node", {
        id: args.id,
        font_weight: style.weight,
      });
    if (style.align !== undefined)
      executeCopied(figma, "set_text_properties", {
        id: args.id,
        align_horizontal: style.align,
      });
    if (style.color !== undefined)
      executeCopied(figma, "set_fill", { id: args.id, color: style.color });
    if (style.line_height !== undefined) node.lineHeight = style.line_height;
    if (style.letter_spacing !== undefined)
      node.letterSpacing = style.letter_spacing;
    return { ok: true };
  },
});
