import { computeAllLayouts } from "@exec-studio/core/layout";
import { mediaRelativePath, readProject } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { computeImageHash, type SceneGraph } from "@exec-studio/scene-graph";
import { createProjectGraph, type ProjectDoc } from "@exec-studio/sync";
import { screenshot } from "@exec-studio/tools";
import { MAX_MEDIA_FILE_BYTES } from "./media-limits";
import { forEachNodeImageHash, mediaKindOf } from "./ops/media";
import { writePreview } from "./preview";
import type { ProjectSession } from "./session";

interface PreviewSnapshot {
  committedRevision: number;
  pageId: string;
  graph: SceneGraph;
  missingMedia: Map<string, string>;
}

function collectSnapshotMedia(
  cachedImages: ReadonlyMap<string, Uint8Array>,
  project: ProjectDoc,
  graph: SceneGraph,
): Map<string, string> {
  const required = new Set<string>();
  for (const node of graph.nodes.values()) {
    forEachNodeImageHash(node, (hash) => required.add(hash));
  }
  const missingMedia = new Map<string, string>();
  for (const hash of required) {
    const cached = cachedImages.get(hash);
    if (cached) {
      graph.images.set(hash, cached);
      continue;
    }
    const record = project.media.get(hash);
    if (!record || mediaKindOf(record) !== "image") continue;
    missingMedia.set(hash, String(record.get("ext")));
  }
  return missingMedia;
}

function captureCleanSnapshot(session: ProjectSession): PreviewSnapshot | null {
  const pageId = session.project.pages.get(0);
  if (!pageId) return null;
  const graph = createProjectGraph(session.project);
  const missingMedia = collectSnapshotMedia(
    session.editor.graph.images,
    session.project,
    graph,
  );
  return {
    committedRevision: session.committedPreviewRevision,
    pageId,
    graph,
    missingMedia,
  };
}

async function populateMissingGraphImages(
  dir: string,
  missingMedia: ReadonlyMap<string, string>,
  graph: SceneGraph,
  shouldContinue: () => boolean,
): Promise<void> {
  for (const [hash, ext] of missingMedia) {
    if (!shouldContinue()) return;
    const bytes = await readBytes(
      dir,
      mediaRelativePath(hash, ext),
      MAX_MEDIA_FILE_BYTES,
      true,
    );
    if (bytes && computeImageHash(bytes) === hash) {
      graph.images.set(hash, bytes);
    }
  }
}

export async function renderPreview(
  session: ProjectSession,
  shouldWrite: () => boolean = () => true,
): Promise<number | null> {
  const canProceed = () => shouldWrite() && !session.project.doc.isDestroyed;
  if (!canProceed()) return null;

  const hasUncommittedChanges =
    session.autosave.dirty ||
    session.docRevision !== session.committedPreviewRevision;

  const snapshot = hasUncommittedChanges
    ? await session.textOperation(async () => {
        if (!canProceed()) return null;
        if (
          !session.autosave.dirty &&
          session.docRevision === session.committedPreviewRevision
        ) {
          return captureCleanSnapshot(session);
        }
        const loaded = await readProject(session.dir);
        try {
          if (!canProceed()) return null;
          const pageId = loaded.project.pages.get(0);
          if (!pageId) return null;
          const graph = createProjectGraph(loaded.project);
          const missingMedia = collectSnapshotMedia(
            session.editor.graph.images,
            loaded.project,
            graph,
          );
          return {
            committedRevision: session.committedPreviewRevision,
            pageId,
            graph,
            missingMedia,
          };
        } finally {
          loaded.project.doc.destroy();
        }
      })
    : captureCleanSnapshot(session);

  if (!snapshot || !canProceed()) return null;
  await populateMissingGraphImages(
    session.dir,
    snapshot.missingMedia,
    snapshot.graph,
    canProceed,
  );
  if (!canProceed()) return null;
  computeAllLayouts(snapshot.graph, snapshot.pageId);
  const result = await screenshot(snapshot.graph, {
    pageId: snapshot.pageId,
    maxSide: 1200,
  });
  if (!canProceed()) return null;
  await writePreview(session.dir, Buffer.from(result.png, "base64"));
  return snapshot.committedRevision;
}
