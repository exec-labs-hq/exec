import * as Y from "yjs";
import {
  ClipboardLimitError,
  prefetchFigmaSchema,
} from "@exec-studio/core/clipboard";
import { computeImageHash, parseDerivedFillKey } from "@exec-studio/scene-graph";
import { createOrigin, createProjectGraph, transact } from "@exec-studio/sync";
import { admitCandidate, assertPageEditable } from "../admission";
import { candidateUpdate } from "../document-validation";
import { refreshSessionConnectors } from "./drawing/connectors";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";
import { encodeStateUpdate, readStateVector } from "../state-vector";
import { createClipboardDecoder } from "./clipboard-decode";
import { embeddedFigmaImages } from "./clipboard-figma-images";
import {
  assertImageBytes,
  imageHashes,
  openClipboardEditor,
  shareImages,
} from "./clipboard-editor";
import {
  CLIPBOARD_BYTES,
  CLIPBOARD_CHANGED_NODES,
} from "./clipboard-limits";
import { loadMedia } from "./media";

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const invalid = (message: string) => new HostError("invalid_arguments", message);
let schema: Promise<void> | undefined;
const ready = () => (schema ??= prefetchFigmaSchema());

/** The client's validated viewport page, else the editor's current page (as media.place). */
function clientPage(session: ProjectSession, clientId: string) {
  const pageId = session.client(clientId).viewport?.pageId;
  return pageId && session.editor.graph.getNode(pageId)?.type === "CANVAS"
    ? pageId
    : session.editor.state.currentPageId;
}

function subtreeSize(session: ProjectSession, roots: string[]) {
  let count = 0;
  const stack = [...roots];
  while (stack.length) {
    const node = session.editor.graph.getNode(stack.pop()!);
    if (!node) continue;
    if (++count > CLIPBOARD_CHANGED_NODES)
      throw new HostError("too_large", "This selection is too large to copy.");
    stack.push(...node.childIds);
  }
}

export async function copyClipboard(
  session: ProjectSession,
  args: { clientId: string; nodeIds: string[] },
) {
  session.client(args.clientId);
  const graph = session.editor.graph;
  if (new Set(args.nodeIds).size !== args.nodeIds.length)
    throw invalid("Canvas selection is invalid.");
  let pageId: string | undefined;
  for (const id of args.nodeIds) {
    const node = graph.getNode(id);
    if (!node) throw new HostError("not_found", "Canvas node does not exist.");
    const page = graph.closest(id, (item) => item.type === "CANVAS")?.id;
    if (node.type === "CANVAS" || !page || (pageId && page !== pageId))
      throw invalid("Canvas selection is invalid.");
    pageId = page;
  }
  subtreeSize(session, args.nodeIds);
  const hashes = imageHashes(graph, args.nodeIds);
  await loadMedia(session);
  session.assertLive();
  const held: Uint8Array[] = [];
  for (const hash of hashes) {
    const bytes = graph.images.get(hash);
    if (!bytes || computeImageHash(bytes) !== hash)
      throw new HostError("not_found", "Canvas image is missing.");
    held.push(bytes);
  }
  assertImageBytes(held);
  await ready();
  const clip = openClipboardEditor(session, pageId!);
  try {
    shareImages(session, clip.editor, hashes);
    clip.editor.select(args.nodeIds);
    const payload = await clip.editor.prepareCopy();
    if (!payload.html || payload.html.length > CLIPBOARD_BYTES)
      throw new HostError("too_large", "This selection is too large to copy.");
    session.assertLive();
    return { html: payload.html, plainText: payload.plainText };
  } finally {
    clip.dispose();
  }
}

export async function prepareClipboard(
  session: ProjectSession,
  args: { clientId: string; html: string; at?: { x: number; y: number } },
) {
  const origin = session.person(args.clientId);
  if (args.html.length > CLIPBOARD_BYTES)
    throw new HostError("too_large", "This is too large to paste.");
  const pageId = clientPage(session, args.clientId);
  assertPageEditable(session, pageId);
  session.reservations.check(origin.actor, { page: pageId });
  await ready();
  await loadMedia(session);
  session.assertLive();
  const viewport = session.client(args.clientId).viewport;
  const clip = openClipboardEditor(
    session,
    pageId,
    viewport?.pageId === pageId ? viewport.rect : undefined,
  );
  try {
    const before = Y.encodeStateVector(session.project.doc);
    try {
      await clip.editor.pasteFromHTML(args.html, args.at, {
        decodeCompressed: createClipboardDecoder(),
      });
    } catch (error) {
      if (error instanceof ClipboardLimitError)
        throw new HostError("too_large", "This is too large to paste.");
      if (error instanceof HostError) throw error;
      throw invalid("This can't be pasted.");
    }
    session.assertLive();
    for (const [hash, bytes] of await embeddedFigmaImages(args.html))
      if (!clip.editor.graph.images.has(hash)) clip.editor.graph.images.set(hash, bytes);
    clip.binding.flush();
    const roots = [...clip.editor.state.selectedIds];
    if (!roots.length) throw invalid("This can't be pasted.");
    const update = Y.encodeStateAsUpdate(clip.project.doc, before);
    const candidate = candidateUpdate(session.project, update, true);
    try {
      const ids = admitCandidate(session, candidate, origin.actor, true);
      if (ids.some((id) => session.project.nodes.has(id)))
        throw new HostError("conflict", "This canvas changed. Try again.");
      const images = missingImages(session, clip.editor.graph, ids);
      const size =
        update.length +
        images.reduce((total, item) => total + item.bytes.length, 0);
      if (size > CLIPBOARD_BYTES)
        throw new HostError("too_large", "This is too large to paste.");
      return { update: b64(update), nodeIds: roots, images };
    } finally {
      candidate.doc.destroy();
    }
  } finally {
    clip.dispose();
  }
}

/** Bytes of new IMAGE fills that the project has not registered; each must hash to its name. */
function missingImages(
  session: ProjectSession,
  graph: ReturnType<typeof createProjectGraph>,
  nodeIds: string[],
) {
  const hashes = new Set<string>();
  for (const id of nodeIds)
    for (const fill of graph.getNode(id)?.fills ?? [])
      if (
        fill.type === "IMAGE" &&
        fill.imageHash &&
        !parseDerivedFillKey(fill.imageHash) &&
        !session.project.media.has(fill.imageHash)
      )
        hashes.add(fill.imageHash);
  const items = [...hashes].map((hash) => {
    const bytes = graph.images.get(hash);
    if (!bytes || computeImageHash(bytes) !== hash)
      throw invalid("This can't be pasted.");
    return { hash, bytes };
  });
  assertImageBytes(items.map((item) => item.bytes));
  return items.map((item) => ({ hash: item.hash, bytes: b64(item.bytes) }));
}

export function commitClipboard(
  session: ProjectSession,
  args: {
    clientId: string;
    actor: string;
    stateVector?: string;
    update: string;
    nodeIds: string[];
  },
) {
  const vector = readStateVector(args.stateVector);
  const origin = session.person(args.clientId, args.actor);
  const bytes = new Uint8Array(Buffer.from(args.update, "base64"));
  const candidate = candidateUpdate(session.project, bytes, true);
  try {
    const pageId = clientPage(session, args.clientId);
    const ids = admitCandidate(session, candidate, origin.actor, true);
    if (ids.some((id) => session.project.nodes.has(id)))
      throw new HostError("conflict", "This canvas changed. Try again.");
    const graph = createProjectGraph(candidate);
    for (const id of args.nodeIds)
      if (
        !ids.includes(id) ||
        graph.closest(id, (item) => item.type === "CANVAS")?.id !== pageId
      )
        throw invalid("This can't be pasted.");
    for (const id of ids)
      for (const fill of graph.getNode(id)?.fills ?? []) {
        if (fill.type !== "IMAGE" || !fill.imageHash) continue;
        const derived = parseDerivedFillKey(fill.imageHash);
        const expectedHash = derived ? derived.hash : fill.imageHash;
        if (!session.project.media.has(expectedHash))
          throw invalid("Canvas image is missing.");
      }
    session.assertLive();
    const paste = createOrigin({ ...origin, label: "Paste" });
    session.personHistory.boundary(args.clientId, () =>
      transact(session.project, paste, () =>
        Y.applyUpdate(session.project.doc, bytes),
      ),
    );
    refreshSessionConnectors(session);
    return {
      nodeIds: args.nodeIds,
      update: encodeStateUpdate(session.project.doc, vector),
      history: session.personHistory.state(args.clientId),
    };
  } finally {
    candidate.doc.destroy();
  }
}
