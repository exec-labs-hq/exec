import * as Y from "yjs";
import { createEditor, type Editor } from "@exec-studio/core/editor/create";
import {
  bindProjectGraph,
  createOrigin,
  createProjectGraph,
  projectDocFrom,
  type ProjectBinding,
  type ProjectDoc,
} from "@exec-studio/sync";
import { parseDerivedFillKey } from "@exec-studio/scene-graph";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { CLIPBOARD_IMAGES, CLIPBOARD_IMAGE_BYTES, CLIPBOARD_BYTES } from "./clipboard-limits";

/**
 * An isolated copy of the authoritative document with its own copied Editor. It never touches
 * the live editor, selection or page, and holds no state beyond one operation.
 */
export interface ClipboardEditor {
  readonly project: ProjectDoc;
  readonly editor: Editor;
  readonly binding: ProjectBinding;
  dispose(): void;
}

type View = { x: number; y: number; width: number; height: number };

/** `view` is the client's reported viewport; without one pasted layers keep their positions. */
export function openClipboardEditor(
  session: ProjectSession,
  pageId: string,
  view?: View,
): ClipboardEditor {
  const doc = new Y.Doc();
  let project: ProjectDoc | undefined;
  let editor: Editor | undefined;
  let binding: ProjectBinding | undefined;
  const dispose = () => {
    binding?.destroy();
    editor?.dispose();
    doc.destroy();
  };
  try {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(session.project.doc));
    project = projectDocFrom(doc);
    editor = createEditor({
      graph: createProjectGraph(project),
      skipInitialGraphSetup: true,
      getViewportSize: () => ({
        width: view?.width ?? 0,
        height: view?.height ?? 0,
      }),
    });
    if (view) {
      editor.state.panX = -view.x;
      editor.state.panY = -view.y;
      editor.state.zoom = 1;
    }
    editor.subscribeToGraph();
    binding = bindProjectGraph(project, editor, () =>
      createOrigin({ actor: "system:clipboard", label: "Clipboard" }),
    );
    editor.state.currentPageId = pageId;
    editor.clearSelection();
  } catch (error) {
    dispose();
    throw error;
  }
  return { project, editor, binding, dispose };
}

/** Shares the already verified registered bytes of the live editor with the isolated one. */
export function shareImages(
  from: ProjectSession,
  to: Editor,
  hashes: Iterable<string>,
) {
  for (const hash of hashes) {
    const bytes = from.editor.graph.images.get(hash);
    if (bytes) to.graph.images.set(hash, bytes);
  }
}

/** Distinct IMAGE fill hashes of the given nodes, bounded before any byte is copied. */
export function imageHashes(
  graph: Editor["graph"],
  roots: Iterable<string>,
): Set<string> {
  const hashes = new Set<string>();
  const stack = [...roots];
  while (stack.length) {
    const node = graph.getNode(stack.pop()!);
    if (!node) continue;
    for (const fill of node.fills)
      if (fill.type === "IMAGE" && fill.imageHash && !parseDerivedFillKey(fill.imageHash))
        hashes.add(fill.imageHash);
    stack.push(...node.childIds);
  }
  if (hashes.size > CLIPBOARD_IMAGES)
    throw new HostError("too_large", "Too many images to copy.");
  return hashes;
}

/** Image count, per-image and total byte limits for bytes already held in memory. */
export function assertImageBytes(images: Iterable<Uint8Array>) {
  let total = 0,
    count = 0;
  for (const bytes of images) {
    count++;
    total += bytes.length;
    if (
      count > CLIPBOARD_IMAGES ||
      bytes.length > CLIPBOARD_IMAGE_BYTES ||
      total > CLIPBOARD_BYTES
    )
      throw new HostError("too_large", "These images are too large to copy.");
  }
}
