import * as v from "valibot";
import { defineTool } from "@exec-studio/core/tools";
import { tryParseColor } from "@exec-studio/scene-graph/color";
import type { VariableType } from "@exec-studio/scene-graph";
import { executeCopied } from "./copied";
import { id, name, text } from "./primitives";

export function validateVariableValue(type: VariableType, value: string): void {
  if (
    (type === "COLOR" && tryParseColor(value) === null) ||
    (type === "FLOAT" && (!value.trim() || !Number.isFinite(Number(value)))) ||
    (type === "BOOLEAN" && value !== "true" && value !== "false")
  )
    throw new Error("Variable value is invalid");
}

const DEFAULT_COLLECTION = "Canvas variables";
export const createCanvasVariable = defineTool({
  name: "create_canvas_variable",
  description:
    "Create a variable, creating its default collection when needed.",
  execution: { kind: "sync", mutation: "document" },
  input: v.strictObject({
    name,
    type: v.picklist(["COLOR", "FLOAT", "STRING", "BOOLEAN"]),
    collection_id: v.optional(id),
    value: v.optional(text),
  }),
  execute: (figma, args) => {
    if (args.value !== undefined) validateVariableValue(args.type, args.value);
    let collectionId = args.collection_id;
    if (collectionId !== undefined) {
      if (!figma.getVariableCollectionById(collectionId))
        throw new Error("Variable collection was not found");
    } else {
      const matches = figma
        .getLocalVariableCollections()
        .filter((collection) => collection.name === DEFAULT_COLLECTION);
      if (matches.length > 1)
        throw new Error("Choose an explicit variable collection");
      collectionId = matches[0]?.id;
      if (collectionId === undefined) {
        const result = executeCopied(figma, "create_collection", {
          name: DEFAULT_COLLECTION,
        });
        if (
          !result ||
          typeof result !== "object" ||
          !("id" in result) ||
          typeof result.id !== "string"
        )
          throw new Error("Variable collection could not be created");
        collectionId = result.id;
      }
    }
    return executeCopied(figma, "create_variable", {
      ...args,
      collection_id: collectionId,
    });
  },
});
