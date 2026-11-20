import * as Y from "yjs";
import { createEditor } from "@exec-studio/core/editor/create";
import { clearablePageLayers, drawingPageBackgroundPatch, refreshSketchConnectors } from "@exec-studio/core/sketch";
import { parseColor } from "@exec-studio/scene-graph/color";
import { computeAllLayouts } from "@exec-studio/core/layout";
import { getNodeEditCapability } from "@exec-studio/core/editor";
import { bindProjectGraph, createOrigin, createProjectGraph, projectDocFrom, transact } from "@exec-studio/sync";
import type { ProjectSession } from "../../session";
import { admitCandidate, assertPageEditable, changedNodeIds } from "../../admission";
import { validateDocument } from "../../document-validation";
import { HostError } from "../../errors";
import { changeShape, createShape } from "./elements";
import type { DrawingArgs } from "./schema";
import { trackCandidate } from "../../run-changes";

export function assertDrawingRevision(session: ProjectSession, revision: string) {
  session.assertLive();
  if (session.drawingRevision !== revision)
    throw new HostError("stale_revision", "This canvas changed. Read it again before editing.");
}

export function applyDrawing(session: ProjectSession, args: DrawingArgs<"edit_drawing">,
  actor: string, page: string, runId?: string) {
  assertDrawingRevision(session, args.base_revision);
  assertPageEditable(session, page);
  session.reservations.check(actor, { page });
  const changesTitle = args.operations.some(op => op.op === "title");
  if (changesTitle) assertDrawingTitleAuthority(session, actor, runId);
  if (!runId && !session.history.hasDrawingCapacity(actor, page))
    throw new HostError("busy", "Too many agents are editing this canvas.");
  const project = projectDocFrom(new Y.Doc());
  const vector = Y.encodeStateVector(session.project.doc);
  Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(session.project.doc));
  const editor = createEditor({ graph: createProjectGraph(project), skipInitialGraphSetup: true });
  editor.subscribeToGraph();
  editor.state.currentPageId = page;
  const origin = createOrigin({ actor, runId, label: "Edit drawing",
    ...(!runId ? { drawingPageId: page, drawingTitle: changesTitle } : {}) });
  const binding = bindProjectGraph(project, editor, () => origin);
  const created: { id: string; ref?: string }[] = [];
  const references = new Map<string, string>();
  const remember = (id: string, ref?: string) => {
    if (ref !== undefined) {
      if (references.has(ref)) throw new HostError("invalid_arguments", "A drawing reference was repeated.");
      references.set(ref, id);
    }
    created.push({ id, ...(ref !== undefined ? { ref } : {}) });
  };
  const resolve = (id: string) => {
    const node = editor.graph.getNode(id.startsWith("@") ? references.get(id.slice(1)) ?? "" : id);
    if (!node || !editor.graph.isDescendant(node.id, page))
      throw new HostError("not_found", "A drawing element could not be found.");
    return node;
  };
  const editable = (id: string) => {
    const node = resolve(id);
    if (!getNodeEditCapability(editor.graph, node.id).editable ||
      editor.graph.closest(node.id, layer => layer.locked)) {
      throw new HostError("read_only", "A drawing layer is locked.");
    }
    return node;
  };
  try {
    for (const op of args.operations) {
      session.assertLive();
      if (op.op === "title") {
        const title = op.title.trim();
        if (!title) throw new HostError("invalid_arguments", "Enter a canvas title.");
        project.meta.set("title", title);
      } else if (op.op === "create") {
        remember(createShape(editor, op, resolve, op.parent ? editable(op.parent).id : page), op.id);
      } else if (op.op === "update") {
        const node = editable(op.id);
        editor.updateNode(node.id, changeShape(node, op, resolve));
        if (node.parentId) editor.fitEnclosingGroups([node.parentId]);
      } else if (op.op === "clear") {
        editor.deleteNodes(clearablePageLayers(editor.graph, page));
      } else if (op.op === "background") {
        const node = editor.graph.getNode(page)!;
        editor.updateNode(node.id, drawingPageBackgroundPatch(node, op.color === null ? null : parseColor(op.color)));
      } else {
        const nodes = op.ids.map(editable);
        const nodeIds = new Set(nodes.map((node) => node.id));
        if (nodeIds.size !== nodes.length)
          throw new HostError("invalid_arguments", "A drawing element was listed twice.");
        if (op.op === "delete") {
          for (const node of nodes) {
            const pending = [...node.childIds];
            while (pending.length) {
              const child = editor.graph.getNode(pending.pop()!);
              if (child?.locked) throw new HostError("read_only", "A selected layer contains locked content.");
              if (child) pending.push(...child.childIds);
            }
          }
          editor.deleteNodes(nodeIds);
        } else if (op.op === "group") {
          editor.select([...nodeIds]);
          const group = editor.groupSelected();
          if (!group) throw new HostError("invalid_arguments", "Select elements that can be grouped.");
          remember(group, op.id);
        } else if (op.op === "ungroup") {
          if (nodes.some((node) => node.type !== "GROUP"))
            throw new HostError("invalid_arguments", "Only groups can be ungrouped.");
          for (const node of nodes) {
            editor.select([node.id]);
            editor.ungroupSelected();
          }
        } else if (op.op === "duplicate") {
          editor.select([...nodeIds]);
          editor.duplicateSelected();
          const copies = [...editor.state.selectedIds].filter((id) => !nodeIds.has(id));
          for (const id of copies) remember(id);
          if (!copies.length)
            throw new HostError("invalid_arguments", "The drawing elements could not be duplicated.");
        } else {
          editor.select([...nodeIds]);
          if (op.to === "front") editor.bringToFront();
          else editor.sendToBack();
        }
      }
    }
    computeAllLayouts(editor.graph, page);
    binding.flush();
    refreshSketchConnectors(editor.graph, page, new Set(changedNodeIds(session.project, project)));
    binding.flush();
    validateDocument(project);
    const changed = admitCandidate(session, project, actor, true);
    if (changed.some(id => {
      const prior = session.project.nodes.get(id)?.get("page");
      const next = project.nodes.get(id)?.get("page");
      return (typeof prior === "string" && prior !== page) || (typeof next === "string" && next !== page);
    })) throw new HostError("read_only", "This drawing edit affects another canvas page.");
    assertDrawingRevision(session, args.base_revision);
    const delta = Y.encodeStateAsUpdate(project.doc, vector);
    const history = session.history.forActor(actor, runId ? { runId } : { drawingPageId: page, limit: 128 });
    history.stopCapturing();
    try {
      trackCandidate(session, origin, project);
      transact(session.project, origin, () => Y.applyUpdate(session.project.doc, delta));
    } finally {
      history.stopCapturing();
    }
    return { revision: session.drawingRevision, created };
  } finally {
    binding.destroy();
    editor.dispose();
    project.doc.destroy();
  }
}

export function assertDrawingTitleAuthority(session: ProjectSession, actor: string, runId?: string) {
  if (runId) throw new HostError("invalid_arguments", "A canvas run cannot change the document title.");
  for (const page of session.project.pages.toArray()) {
    assertPageEditable(session, page);
    session.reservations.check(actor, { page });
  }
}
