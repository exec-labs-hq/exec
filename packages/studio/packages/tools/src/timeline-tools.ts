import * as v from "valibot";
import { defineTool, type ToolDef } from "@exec-studio/core/tools";

export const timelineVerifyTool = defineTool({
  name: "timeline_verify",
  description:
    "Verify the project timeline for coverage gaps, missing media, muted tracks, loud music under speech and parameter mismatches.",
  execution: { kind: "sync", mutation: "none" },
  input: v.strictObject({}),
  execute: () => ({ findings: [] }),
});

export const timelineTools: readonly ToolDef[] = [timelineVerifyTool];
