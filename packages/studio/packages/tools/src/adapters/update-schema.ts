import * as v from "valibot";
import {
  autoResize,
  direction,
  finite,
  hasFields,
  name,
  nonnegative,
  positive,
  sizing,
  text,
  unit,
} from "./primitives";

export const layoutEntries = {
  direction: v.optional(v.picklist(["HORIZONTAL", "VERTICAL"])),
  spacing: v.optional(nonnegative),
  padding: v.optional(nonnegative),
  padding_horizontal: v.optional(nonnegative),
  padding_vertical: v.optional(nonnegative),
  align: v.optional(v.picklist(["MIN", "CENTER", "MAX", "SPACE_BETWEEN"])),
  counter_align: v.optional(v.picklist(["MIN", "CENTER", "MAX", "STRETCH"])),
  flow_direction: v.optional(direction),
};
export const nodeProps = v.pipe(
  v.strictObject({
    ...layoutEntries,
    sizing_horizontal: v.optional(sizing),
    sizing_vertical: v.optional(sizing),
    grow: v.optional(nonnegative),
    x: v.optional(finite),
    y: v.optional(finite),
    width: v.optional(positive),
    height: v.optional(positive),
    opacity: v.optional(unit),
    corner_radius: v.optional(nonnegative),
    visible: v.optional(v.boolean()),
    text: v.optional(text),
    text_direction: v.optional(direction),
    font_size: v.optional(positive),
    font_weight: v.optional(v.pipe(finite, v.minValue(100), v.maxValue(900))),
    name: v.optional(name),
    auto_resize: v.optional(autoResize),
  }),
  v.check(hasFields, "Provide a node property"),
);
