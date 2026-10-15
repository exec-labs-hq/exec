import * as v from "valibot";
import { EXPORT_FORMAT_IDS } from "@exec-studio/scene-graph/export-format";
import { finite, nonNegative } from "./paint-validation";

const string = v.string();
const optional = v.optional;
const nullable = v.nullable;
const overrideValue = v.pipe(
  v.object({ defined: v.boolean(), value: optional(v.unknown()) }),
  v.check((entry) => !entry.defined || Object.hasOwn(entry, "value")),
);
const fields = v.array(v.tuple([string, overrideValue]));
export const overrideState = v.object({
  self: fields,
  descendants: v.array(v.tuple([string, fields])),
});
const schemas: Record<string, v.GenericSchema> = {
  componentPropertyDefinitions: v.array(
    v.object({
      id: string,
      name: string,
      type: v.picklist(["VARIANT", "TEXT", "BOOLEAN", "INSTANCE_SWAP", "SLOT"]),
      defaultValue: string,
      variantOptions: optional(v.array(string)),
      preferredValues: optional(v.array(string)),
      description: optional(string),
      slotSettings: optional(
        v.object({
          minChildren: optional(nonNegative),
          maxChildren: optional(nonNegative),
          allowPreferredValuesOnly: v.boolean(),
          displayEmptyByDefault: v.boolean(),
          stretchChildOnInsert: v.boolean(),
        }),
      ),
    }),
  ),
  componentPropertyReferences: v.array(
    v.object({
      propertyId: string,
      field: v.picklist(["VISIBLE", "TEXT", "INSTANCE_SWAP", "SLOT_CONTENT"]),
    }),
  ),
  librarySource: nullable(
    v.object({
      identity: v.object({
        libraryId: string,
        assetKey: string,
        revisionId: string,
      }),
      sourceNodeId: nullable(string),
      readOnly: v.boolean(),
    }),
  ),
  sharedStyleType: nullable(v.picklist(["FILL", "TEXT", "EFFECT", "GRID"])),
  exportSettings: v.array(
    v.object({
      scale: v.pipe(finite, v.minValue(0)),
      format: v.picklist(EXPORT_FORMAT_IDS),
    }),
  ),
  instanceOverrides: overrideState,
};
for (const field of [
  "fillStyleId",
  "strokeStyleId",
  "textStyleId",
  "effectStyleId",
  "gridStyleId",
  "componentId",
  "componentKey",
  "sourceLibraryKey",
  "publishId",
  "overrideKey",
  "sharedSymbolVersion",
  "publishedVersion",
])
  schemas[field] = nullable(string);
for (const field of ["minWidth", "maxWidth", "minHeight", "maxHeight"])
  schemas[field] = nullable(nonNegative);
export const structureFieldSchemas = schemas;
