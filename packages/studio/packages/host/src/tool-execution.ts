import * as Y from "yjs";
import { createEditor } from "@exec-studio/core/editor/create";
import { computeAllLayouts } from "@exec-studio/core/layout";
import {
  createOrigin,
  transact,
  projectDocFrom,
  createProjectGraph,
  bindProjectGraph,
} from "@exec-studio/sync";
import {
  CanvasInputError,
  createHeadlessFigma,
  getCuratedTool,
  reasonOfResultText,
  validatedToolArgs,
} from "@exec-studio/tools";
import { candidateUpdate, validateDocument } from "./document-validation";
import { HostError } from "./errors";
import type { ProjectSession } from "./session";
import { admitCandidate } from "./admission";
import { mediaPathsFor } from "./ops/media-path";
import { executeTimelineTool, isTimelineToolName } from "./ops/timeline";
import { renderCandidate } from "./render";
import { trackCandidate } from "./run-changes";
import { drawingCategory, drawingDiscovery, isDrawingTool, resolveDrawingPage } from "./ops/drawing/dispatch";
import { refreshCandidateConnectors } from "./ops/drawing/connectors";
/** The agent-facing reason a call was invalid: a closed reason and a short field path, never raw text. */
function inputDetails(error: unknown) {
  return error instanceof CanvasInputError
    ? { reason: error.reason, ...(error.field ? { field: error.field } : {}) }
    : undefined;
}

export async function executeDiscovery(
  name: "tool_catalog" | "tool_schema",
  rawArgs: Record<string, unknown>,
  allowDrawing: { read?: boolean; write?: boolean; history?: boolean } = {},
) {
  try {
    const drawing = drawingDiscovery(name, rawArgs, allowDrawing);
    if (drawing) return drawing;
    const tool = getCuratedTool(name);
    const result = await tool.execute(undefined as never, validatedToolArgs(tool, rawArgs));
    const category = drawingCategory(allowDrawing);
    if (category && result && typeof result === 'object' && 'categories' in result && Array.isArray(result.categories))
      return { categories: [...result.categories, category] };
    return result;
  } catch (error) {
    throw new HostError(
      "invalid_arguments",
      "Canvas tool arguments are invalid.",
      inputDetails(error),
    );
  }
}

export async function executeTool(
  session: ProjectSession,
  name: string,
  rawArgs: Record<string, unknown>,
  actor: string,
  runId?: string,
  expect?: "read" | "write",
  pageId?: string,
) {
  return (
    await executeTools(
      session,
      [{ tool: name, args: rawArgs }],
      actor,
      runId,
      expect,
      pageId,
    )
  )[0];
}

export async function executeTools(
  session: ProjectSession,
  calls: { tool: string; args: Record<string, unknown> }[],
  actor: string,
  runId?: string,
  expect?: "read" | "write",
  requestedPage?: string,
) {
  if (!actor.startsWith("agent:"))
    throw new HostError("invalid_arguments", "Canvas tool actor is invalid.");
  const pageId = resolveDrawingPage(session, requestedPage, actor, runId);
  if (calls.some((call) => isDrawingTool(call.tool)))
    throw new HostError("invalid_arguments", "Drawing actions use one named canvas call.");
  if (calls.every((call) => isTimelineToolName(call.tool))) {
    const out: unknown[] = [];
    for (const call of calls) {
      out.push(await executeTimelineTool(session, call.tool, call.args, actor, runId, expect));
    }
    return out;
  }
  const prepared = calls.map((call) => {
    try {
      const tool = getCuratedTool(call.tool);
      return { tool, args: validatedToolArgs(tool, call.args) };
    } catch (error) {
      throw new HostError(
        "invalid_arguments",
        expect === undefined
          ? "Canvas tool arguments are invalid."
          : "Canvas tool arguments are invalid. Use canvas_tool_schema to see them.",
        inputDetails(error),
      );
    }
  });
  if (
    expect !== undefined &&
    prepared.some(({ tool }) => tool.mutates !== (expect === "write"))
  )
    throw new HostError(
      "invalid_arguments",
      expect === "write"
        ? "This tool only reads. Use canvas_call."
        : "This tool changes the canvas. Use canvas_apply.",
    );
  const mutation = prepared.some(
    ({ tool }) =>
      tool.execution.mutation !== "none" && tool.execution.mutation !== "view",
  );
  if (mutation) session.reservations.check(actor, { page: pageId });
  const project = projectDocFrom(new Y.Doc());
  Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(session.project.doc));
  const editor = createEditor({
    graph: createProjectGraph(project),
    skipInitialGraphSetup: true,
  });
  editor.subscribeToGraph();
  editor.state.currentPageId = pageId;
  const origin = createOrigin({
    actor,
    runId,
    label:
      calls.length === 1 ? calls[0].tool.replaceAll("_", " ") : "Update canvas",
  });
  const binding = bindProjectGraph(project, editor, () => origin);
  const figma = createHeadlessFigma(editor.graph);
  figma.currentPage = figma.wrapNode(pageId);
  const media = mediaPathsFor(session);
  figma.mediaPath = media.pathOf;
  for (const [hash, bytes] of session.editor.graph.images)
    editor.graph.images.set(hash, bytes);
  try {
    const results: unknown[] = [];
    for (const { tool, args } of prepared) {
      const result =
        tool.name === "render"
          ? await renderCandidate(editor.graph, pageId, args)
          : await tool.execute(figma, args);
      if (
        result &&
        typeof result === "object" &&
        ("error" in result ||
          ("errors" in result &&
            Array.isArray(result.errors) &&
            result.errors.length))
      ) {
        const reason = reasonOfResultText((result as { error?: unknown }).error);
        throw new HostError(
          "invalid_arguments",
          "The canvas tool could not complete.",
          reason ? { reason } : undefined,
        );
      }
      results.push(result);
    }
    await media.verify();
    if (mutation) {
      computeAllLayouts(editor.graph, pageId);
      binding.flush();
      refreshCandidateConnectors(session, project, editor.graph);
      binding.flush();
      validateDocument(project);
      session.assertLive();
      const delta = Y.encodeStateAsUpdate(
        project.doc,
        Y.encodeStateVector(session.project.doc),
      );
      const validated = candidateUpdate(session.project, delta);
      try {
        admitCandidate(session, validated, actor, true);
        trackCandidate(session, origin, validated);
        transact(session.project, origin, () =>
          Y.applyUpdate(session.project.doc, delta),
        );
      } finally {
        validated.doc.destroy();
      }
    }
    return results;
  } catch (error) {
    if (error instanceof HostError) throw error;
    throw new HostError(
      "invalid_arguments",
      "The canvas tool could not complete.",
      inputDetails(error),
    );
  } finally {
    binding.destroy();
    editor.dispose();
    project.doc.destroy();
  }
}
