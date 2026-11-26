import * as v from "valibot";
import { ALL_TOOLS, type ToolDef } from "@exec-studio/core/tools";
import { adapterTools } from "./adapters";
import { TOOL_CATEGORIES } from "./catalog";
import { createDiscoveryTools } from "./discovery";
import { CanvasInputError, fieldPath } from "./invalid-input";
import { motionTools } from "./motion-tools";
import { timelineTools } from "./timeline-tools";
const table = new Map(
  [
    ...ALL_TOOLS.filter((tool) => TOOL_CATEGORIES.has(tool.name)),
    ...adapterTools,
    ...timelineTools,
    ...motionTools,
  ].map((tool) => [tool.name, tool]),
);
for (const tool of createDiscoveryTools((name) => table.get(name)))
  table.set(tool.name, tool);
export function getCuratedTool(name: string): ToolDef {
  const tool = table.get(name);
  if (!tool) throw new Error("Unknown canvas tool");
  return tool;
}
export function validatedToolArgs(
  tool: ToolDef,
  args: Record<string, unknown>,
) {
  if (Object.hasOwn(args, "path")) throw new CanvasInputError("unknown_field", "path");
  const result = v.safeParse(tool.input, args);
  if (result.success) return result.output;
  const issue = result.issues[0];
  throw new CanvasInputError(
    issue.expected === "never"
      ? "unknown_field"
      : issue.received === "undefined"
        ? "missing_field"
        : "bad_value",
    fieldPath((issue.path ?? []).map((item) => item.key)),
  );
}
export const curatedTools: readonly ToolDef[] = [...table.values()];
