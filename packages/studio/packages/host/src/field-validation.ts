import * as v from "valibot";
import { HostError } from "./errors";
import { createDefaultNode, type SceneNode } from "@exec-studio/scene-graph";
import {
  overrideState,
  structureFieldSchemas,
} from "./structure-field-validation";
import {
  blendMode,
  color,
  effect,
  fill,
  finite,
  matrix,
  nonNegative,
  stroke,
  strokeAlign,
  strokeCap,
  strokeJoin,
  unit,
  vector,
} from "./paint-validation";
import {
  derivedGlyph,
  geometry,
  network,
  rect,
  textPath,
} from "./geometry-validation";
import { nodeMediaSchema } from "./media-schema";

const optional = v.optional;
const nullable = v.nullable;
const string = v.string();
const index = v.pipe(nonNegative, v.integer());
const direction = v.picklist(["AUTO", "LTR", "RTL"]);
const constraint = v.picklist(["MIN", "CENTER", "MAX", "STRETCH", "SCALE"]);
const decoration = v.picklist(["NONE", "UNDERLINE", "STRIKETHROUGH"]);
const decorationStyle = v.picklist(["SOLID", "DOTTED", "WAVY"]);
const fontVariation = v.object({ axis: string, value: finite });
const fontFeature = v.object({ tag: string, enabled: v.boolean() });
const textStyle = v.object({
  fontWeight: optional(nonNegative),
  italic: optional(v.boolean()),
  fontSize: optional(nonNegative),
  fontFamily: optional(string),
  letterSpacing: optional(finite),
  lineHeight: optional(nullable(nonNegative)),
  fills: optional(v.array(fill)),
  fontVariations: optional(v.array(fontVariation)),
  fontFeatures: optional(v.array(fontFeature)),
  textLanguage: optional(nullable(string)),
  textDecoration: optional(decoration),
  textDecorationStyle: optional(decorationStyle),
  textDecorationThickness: optional(nullable(nonNegative)),
  textDecorationFills: optional(v.array(fill)),
  textDecorationSkipInk: optional(v.boolean()),
  textUnderlineOffset: optional(nullable(finite)),
});
const track = v.object({
  sizing: v.picklist(["FIXED", "FR", "AUTO"]),
  value: nonNegative,
});
const strings = v.record(string, string);
const scales = v.record(string, finite);
const source = v.object({
  format: nullable(v.literal("fig")),
  id: nullable(string),
  orderKey: nullable(string),
  editedFields: v.array(string),
  fig: v.object({
    rawSize: nullable(vector),
    rawTransform: nullable(matrix),
    rawNodeFields: v.record(string, v.unknown()),
    layout: nullable(v.record(string, v.unknown())),
    symbolOverrides: v.array(v.unknown()),
    componentPropAssignments: v.array(v.unknown()),
    derivedSymbolData: v.array(v.unknown()),
    derivedSymbolDataLayoutVersion: nullable(finite),
    uniformScaleFactor: nullable(finite),
  }),
});
const defaults = createDefaultNode(() => "0:0", "RECTANGLE");
const schemas: Record<string, v.GenericSchema> = {
  ...structureFieldSchemas,
  fills: v.array(fill),
  strokes: v.array(stroke),
  effects: v.array(effect),
  textDecorationFills: v.array(fill),
  source,
  blendMode,
  vectorNetwork: nullable(network),
  fillGeometry: v.array(geometry),
  strokeGeometry: v.array(geometry),
  derivedTextGlyphs: nullable(v.array(derivedGlyph)),
  textPathData: nullable(textPath),
  textPathBox: nullable(rect),
  media: nullable(nodeMediaSchema),
  arcData: nullable(
    v.object({ startingAngle: finite, endingAngle: finite, innerRadius: unit }),
  ),
  derivedLayout: nullable(
    v.object({
      x: optional(finite),
      y: optional(finite),
      width: optional(nonNegative),
      height: optional(nonNegative),
    }),
  ),
  styleRuns: v.array(
    v.object({ start: index, length: index, style: textStyle }),
  ),
  fontVariations: v.array(fontVariation),
  fontFeatures: v.array(fontFeature),
  fontSize: nonNegative,
  fontWeight: nonNegative,
  lineHeight: nullable(nonNegative),
  maxLines: nullable(index),
  textDecorationThickness: nullable(nonNegative),
  textUnderlineOffset: nullable(finite),
  textDirection: direction,
  textLanguage: nullable(string),
  textAlignVertical: v.picklist(["TOP", "CENTER", "BOTTOM"]),
  textAlignHorizontal: v.picklist(["LEFT", "CENTER", "RIGHT", "JUSTIFIED"]),
  textAutoResize: v.picklist([
    "NONE",
    "HEIGHT",
    "WIDTH_AND_HEIGHT",
    "TRUNCATE",
  ]),
  textCase: v.picklist(["ORIGINAL", "UPPER", "LOWER", "TITLE"]),
  textDecoration: decoration,
  textDecorationStyle: decorationStyle,
  leadingTrim: v.picklist(["NONE", "CAP_HEIGHT"]),
  textTruncation: v.picklist(["DISABLED", "ENDING"]),
  layoutMode: v.picklist(["NONE", "HORIZONTAL", "VERTICAL", "GRID"]),
  layoutDirection: direction,
  layoutWrap: v.picklist(["NO_WRAP", "WRAP"]),
  primaryAxisAlign: v.picklist(["MIN", "CENTER", "MAX", "SPACE_BETWEEN"]),
  counterAxisAlign: v.picklist(["MIN", "CENTER", "MAX", "STRETCH", "BASELINE"]),
  primaryAxisSizing: v.picklist(["FIXED", "HUG"]),
  counterAxisSizing: v.picklist(["FIXED", "HUG"]),
  layoutPositioning: v.picklist(["AUTO", "ABSOLUTE"]),
  layoutAlignSelf: v.picklist([
    "AUTO",
    "MIN",
    "CENTER",
    "MAX",
    "STRETCH",
    "BASELINE",
  ]),
  counterAxisAlignContent: v.picklist(["AUTO", "SPACE_BETWEEN"]),
  horizontalConstraint: constraint,
  verticalConstraint: constraint,
  maskType: v.picklist(["ALPHA", "VECTOR", "LUMINANCE"]),
  strokeAlign,
  strokeCap,
  strokeJoin,
  handleMirroring: v.picklist(["NONE", "ANGLE", "ANGLE_AND_LENGTH"]),
  booleanOperation: optional(
    v.picklist(["UNION", "SUBTRACT", "INTERSECT", "EXCLUDE"]),
  ),
  dashPattern: v.array(nonNegative),
  gridTemplateColumns: v.array(track),
  gridTemplateRows: v.array(track),
  gridPosition: nullable(
    v.object({ column: index, row: index, columnSpan: index, rowSpan: index }),
  ),
  pluginData: v.array(
    v.object({ pluginId: string, key: string, value: string }),
  ),
  pluginRelaunchData: v.array(
    v.object({
      pluginId: string,
      command: string,
      message: string,
      isDeleted: v.boolean(),
    }),
  ),
  boundVariables: strings,
  variableModes: strings,
  variableBindingScales: scales,
  variableAssignmentScales: scales,
  componentPropertyAssignments: strings,
  componentPropertyValues: strings,
  symbolLinks: v.array(
    v.object({
      uri: string,
      displayName: optional(string),
      displayText: optional(string),
    }),
  ),
  variantPropSpecs: v.array(v.object({ propDefId: string, value: string })),
  guides: v.array(
    v.object({
      id: string,
      axis: v.picklist(["x", "y"]),
      position: finite,
      figGuid: optional(v.object({ sessionID: index, localID: index })),
    }),
  ),
  layoutGrids: v.array(
    v.object({
      visible: optional(v.boolean()),
      color: optional(color),
      pattern: optional(v.picklist(["COLUMNS", "ROWS", "GRID"])),
      axis: optional(v.picklist(["X", "Y"])),
      type: optional(v.picklist(["MIN", "CENTER", "MAX", "STRETCH"])),
      alignment: optional(v.picklist(["MIN", "CENTER", "MAX", "STRETCH"])),
      numSections: optional(finite),
      count: optional(finite),
      offset: optional(finite),
      sectionSize: optional(finite),
      gutterSize: optional(finite),
    }),
  ),
};

export function validateRenderingField(field: string, value: unknown): void {
  const schema = schemas[field];
  const bad = () => {
    throw new HostError("invalid_arguments", "Canvas changes are invalid.");
  };
  if (schema && !v.is(schema, value)) bad();
  if (field !== "instanceOverrides") return;
  const parsed = v.parse(overrideState, value);
  for (const [name, entry] of [
    ...parsed.self,
    ...parsed.descendants.flatMap(([, entries]) => entries),
  ]) {
    // Copied instance edits use true as an override marker without a stored payload.
    if (!entry.defined || entry.value === true) continue;
    if (name === "instanceOverrides") bad();
    if (Object.hasOwn(defaults, name)) {
      const fallback = defaults[name as keyof SceneNode];
      if (
        fallback !== null &&
        entry.value !== undefined &&
        typeof fallback !== typeof entry.value
      )
        bad();
      if (entry.value !== undefined) validateRenderingField(name, entry.value);
    }
  }
}
