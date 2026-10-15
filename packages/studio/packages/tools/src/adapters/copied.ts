import { ALL_TOOLS } from "@exec-studio/core/tools";
import type { FigmaAPI } from "@exec-studio/core/figma-api";
import { CanvasInputError, reasonOfResultText } from "../invalid-input";

const tools = new Map(ALL_TOOLS.map((tool) => [tool.name, tool]));

export function executeCopied(
  figma: FigmaAPI,
  name: string,
  args: Record<string, unknown>,
): unknown {
  const tool = tools.get(name);
  if (!tool || tool.execution.kind !== "sync")
    throw new Error("Canvas adapter requires a copied synchronous tool");
  const result = tool.execute(figma, args);
  if (result && typeof result === "object") {
    if (
      ("error" in result && result.error !== undefined) ||
      ("errors" in result &&
        Array.isArray(result.errors) &&
        result.errors.length)
    ) {
      const reason = "error" in result ? reasonOfResultText(result.error) : undefined;
      if (reason) throw new CanvasInputError(reason);
      throw new Error("The canvas operation could not complete");
    }
  }
  return result;
}
