import type { ToolDef } from "@exec-studio/core/tools";
import { setTextStyle } from "./text";
import { describeCanvasNodes, queryCanvasNodes, readCanvasTree } from "./read";
import { createCanvasFrame, structureCanvasNodes } from "./structure";
import { setPaints } from "./paints";
import { updateCanvasNodes } from "./updates";
import { createCanvasVariable } from "./variables";

export const adapterTools: readonly ToolDef[] = [
  setTextStyle,
  setPaints,
  updateCanvasNodes,
  createCanvasVariable,
  readCanvasTree,
  describeCanvasNodes,
  queryCanvasNodes,
  createCanvasFrame,
  structureCanvasNodes,
];
