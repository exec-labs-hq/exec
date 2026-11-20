import * as v from "valibot";
import { toolInputSchema, toolSummary, CanvasInputError } from "@exec-studio/tools";
import { assertPageEditable } from "../../admission";
import { HostError } from "../../errors";
import type { ProjectSession } from "../../session";
import { applyDrawing, assertDrawingRevision, assertDrawingTitleAuthority } from "./apply";
import { readDrawing } from "./read";
import { drawingRequests, type DrawingArgs, type DrawingOp } from "./schema";
import { refreshSessionConnectors } from "./connectors";

const descriptions: Record<DrawingOp, string> = {
  read_drawing: "Read bounded drawing geometry, colors, and connector bindings on a canvas page. Pass a page in the outer call and reread after a conflict.",
  edit_drawing: "Apply an atomic batch of drawing edits using the revision from read_drawing. Use @alias to refer to an element created earlier in this batch.",
  drawing_history: "Undo or redo your own drawing edit on this page using its current revision.",
  checkpoint: "Save pending canvas edits in the current draft or saved workspace.",
};

export function isDrawingTool(name: string): name is DrawingOp {
  return Object.hasOwn(drawingRequests, name);
}

export function drawingDiscovery(name: "tool_catalog" | "tool_schema", args: Record<string, unknown>,
  allow: { read?: boolean; write?: boolean; history?: boolean }) {
  const names = (Object.keys(descriptions) as DrawingOp[]).filter(tool =>
    allow.read && (tool === "read_drawing" || (allow.write && (tool !== "drawing_history" || allow.history))));
  if (name === "tool_catalog" && args.category === "Drawing") {
    if (Object.keys(args).length !== 1) throw new CanvasInputError("unknown_tool", undefined, "Invalid canvas category");
    return { category: "Drawing", tools: names.map(name => ({
      name, summary: toolSummary(descriptions[name]), mutates: name !== "read_drawing",
    })) };
  }
  if (name === "tool_schema" && typeof args.name === "string" && isDrawingTool(args.name)) {
    const tool = args.name;
    if (Object.keys(args).length !== 1 || !names.includes(tool))
      throw new CanvasInputError("unknown_tool", undefined, "Unknown canvas tool");
    const mutates = tool !== "read_drawing";
    return {
      name: tool, category: "Drawing", mutates, door: mutates ? "canvas_apply" : "canvas_call",
      description: descriptions[tool], input: toolInputSchema(drawingRequests[tool]),
    };
  }
  return undefined;
}

export function drawingCategory(allow: { read?: boolean; write?: boolean; history?: boolean }) {
  return allow.read ? {
    category: "Drawing", description: "Inspect, edit, checkpoint, and undo drawing objects.", count: allow.write ? (allow.history ? 4 : 3) : 1,
  } : undefined;
}

export function resolveDrawingPage(session: ProjectSession, pageId?: string, actor?: string, runId?: string): string {
  const run = runId ? session.runs.get(runId) : undefined;
  if (runId && (!run || run.actor !== actor || run.phase !== "running"))
    throw new HostError("busy", "This canvas run is not active.");
  if (run && pageId !== undefined && run.pageId !== pageId)
    throw new HostError("read_only", "This canvas run is assigned to a different page.");
  const page = pageId ?? run?.pageId ?? session.editor.state.currentPageId;
  if (!session.project.pages.toArray().includes(page))
    throw new HostError("not_found", "Canvas page does not exist.");
  return page;
}

function history(session: ProjectSession, args: DrawingArgs<"drawing_history">, actor: string, page: string) {
  assertDrawingRevision(session, args.base_revision);
  assertPageEditable(session, page);
  session.reservations.check(actor, { page });
  const undo = session.history.getDrawingActor(actor, page);
  const stack = args.direction === "undo" ? undo?.undoStack : undo?.redoStack;
  if (stack?.some(item => item.meta.get("drawingTitle") === true))
    assertDrawingTitleAuthority(session, actor);
  undo?.stopCapturing();
  const item = args.direction === "undo" ? undo?.undo() : undo?.redo();
  if (!item) throw new HostError("not_found", "There is no available drawing edit in that direction.");
  undo?.stopCapturing();
  refreshSessionConnectors(session, [page]);
  return { revision: session.drawingRevision };
}

function parseDrawing<T extends DrawingOp>(op: T, raw: unknown) {
  const result = v.safeParse(drawingRequests[op], raw);
  if (!result.success) throw new HostError("invalid_arguments", "Drawing tool arguments are invalid. See canvas_tool_schema.");
  return result.output as DrawingArgs<T>;
}

export async function dispatchDrawing(session: ProjectSession, op: DrawingOp, raw: unknown,
  actor: string, pageId?: string, runId?: string, expect?: "read" | "write") {
  if (!actor.startsWith("agent:")) throw new HostError("invalid_arguments", "Canvas tool actor is invalid.");
  const read = op === "read_drawing";
  if (expect !== (read ? "read" : "write"))
    throw new HostError("invalid_arguments", read ? "Use canvas_call to read drawing objects." : "Use canvas_apply to change drawing objects.");
  if (session.readOnly && !read) throw new HostError("read_only", "This canvas is read only.");
  const page = resolveDrawingPage(session, pageId, actor, runId);
  switch (op) {
    case "read_drawing": return readDrawing(session, parseDrawing(op, raw), page);
    case "edit_drawing": return applyDrawing(session, parseDrawing(op, raw), actor, page, runId);
    case "drawing_history":
      if (runId) throw new HostError("invalid_arguments", "Use the canvas run history to undo a run.");
      return history(session, parseDrawing(op, raw), actor, page);
    case "checkpoint":
      parseDrawing(op, raw);
      if (session.conflicts.length || session.mergeConflicts.length)
        throw new HostError("conflict", "Resolve the canvas file conflict before saving.");
      session.assertLive();
      await session.autosave.flush();
      session.assertLive();
      return { revision: session.drawingRevision };
  }
}
