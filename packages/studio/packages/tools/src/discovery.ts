import * as v from "valibot";
import { toJsonSchema } from "@valibot/to-json-schema";
import { defineTool, type ToolDef } from "@exec-studio/core/tools";
import { CATEGORIES, TOOL_CATEGORIES, type ToolCategory } from "./catalog";
import { CanvasInputError } from "./invalid-input";

const MAX_SUMMARY = 110;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;

/** The first sentence of the tool's own description, so the catalog can never disagree with the tool. */
export function summarize(description: string): string {
  const first = description.trim().split(/(?<=[.!?])\s/)[0] ?? "";
  const line = first.replace(/\s+/g, " ");
  return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY - 1)}…` : line;
}

export const toolInputSchema = (input: ToolDef['input']) => toJsonSchema(input, { errorMode: 'ignore' });

/**
 * `tool_catalog` and `tool_schema`: how an agent discovers every other tool. They are read-only, derive
 * everything from the table they are given, and return bounded text, never a document.
 */
export function createDiscoveryTools(lookup: (name: string) => ToolDef | undefined): ToolDef[] {
  const inCategory = (category: ToolCategory) =>
    [...TOOL_CATEGORIES]
      .filter(([, value]) => value === category)
      .flatMap(([name]) => {
        const tool = lookup(name);
        return tool ? [{ name, summary: summarize(tool.description), mutates: tool.mutates }] : [];
      });
  const catalog = defineTool({
    name: "tool_catalog",
    description: "List tool categories, or the tools in one category with a one-line summary each.",
    execution: { kind: "sync", mutation: "none" },
    input: v.strictObject({ category: v.optional(v.picklist(Object.keys(CATEGORIES) as ToolCategory[])) }),
    execute: (_figma, args) =>
      args.category === undefined
        ? {
            categories: (Object.keys(CATEGORIES) as ToolCategory[]).map((category) => ({
              category,
              description: CATEGORIES[category],
              count: inCategory(category).length,
            })),
          }
        : { category: args.category, tools: inCategory(args.category) },
  });
  const schema = defineTool({
    name: "tool_schema",
    description: "Show the exact arguments of one tool by name.",
    execution: { kind: "sync", mutation: "none" },
    input: v.strictObject({ name: v.pipe(v.string(), v.regex(NAME)) }),
    execute: (_figma, args) => {
      const category = TOOL_CATEGORIES.get(args.name);
      const tool = category === undefined ? undefined : lookup(args.name);
      // A classified refusal, so the agent is told to list the tools instead of getting the generic copy.
      if (!category || !tool) throw new CanvasInputError("unknown_tool", undefined, "Unknown canvas tool");
      return {
        name: tool.name,
        category,
        mutates: tool.mutates,
        door: tool.mutates ? "canvas_apply" : "canvas_call",
        description: tool.description,
        input: toolInputSchema(tool.input),
      };
    },
  });
  return [catalog, schema];
}
