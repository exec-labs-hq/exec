import * as Y from "yjs";
import { applyTimelineState, hasTimeline, readProject, readTimeline, TIMELINE_ROOT_KEY } from "@exec-studio/project";
import { createOrigin, transact } from "@exec-studio/sync";
import type { ProjectSession } from "../session";
import { validateDocument } from "../document-validation";
import { HostError } from "../errors";
import { conflictState } from "../admission";
import { refreshSessionConnectors } from "./drawing/connectors";
function copyMap<T>(target: Y.Map<T>, source: Y.Map<T>) {
  target.clear();
  for (const [key, value] of source)
    target.set(
      key,
      (value instanceof Y.AbstractType
        ? value.clone()
        : structuredClone(value)) as T,
    );
}
export function reloadDisk(session: ProjectSession) {
  return session.textOperation(() => loadFromDisk(session));
}
async function loadFromDisk(session: ProjectSession) {
  const loaded = await readProject(session.dir);
  try {
    if (
      loaded.project.meta.get("id") !== session.id ||
      loaded.project.meta.get("schema") !== session.project.meta.get("schema") ||
      loaded.project.meta.get("root") !== session.project.meta.get("root")
    )
      throw new HostError("conflict", "Canvas file identity changed.");
    validateDocument(loaded.project);
    session.autosave.paused = true;
    transact(
      session.project,
      createOrigin({ actor: "system:reload", label: "Load canvas from disk" }),
      () => {
        for (const key of ["meta", "settings"] as const)
          copyMap(session.project[key], loaded.project[key]);
        // Generation history is not canvas content: the live records stay, and history pulled since
        // opening joins when the canvas next opens.
        for (const key of [
          "nodes",
          "variables",
          "collections",
          "media",
        ] as const)
          copyMap(session.project[key], loaded.project[key]);
        session.project.pages.delete(0, session.project.pages.length);
        session.project.pages.insert(0, loaded.project.pages.toArray());
        if (hasTimeline(loaded.project.doc)) {
          applyTimelineState(session.project.doc, readTimeline(loaded.project.doc));
        } else if (session.project.doc.share.has(TIMELINE_ROOT_KEY)) {
          session.project.doc.getMap(TIMELINE_ROOT_KEY).clear();
        }
      },
    );
    session.fileHashes = loaded.fileHashes;
    session.conflicts = [];
    session.mergeConflicts = loaded.conflicts;
    refreshSessionConnectors(session);
    session.autosave.dirty = false;
    session.autosave.paused = false;
    if (loaded.legacyManifest && !session.readOnly) session.autosave.changed();
    const reloadedRevision = Math.max(
      session.docRevision,
      session.committedPreviewRevision + 1,
    );
    session.docRevision = reloadedRevision;
    session.committedPreviewRevision = reloadedRevision;
    session.preview.cancel();
    session.preview.schedule(reloadedRevision);
    session.history.clear();
    for (const client of session.clients.values()) {
      client.selection = client.selection.filter((id) =>
        session.project.nodes.has(id),
      );
      if (
        client.viewport &&
        !session.project.pages.toArray().includes(client.viewport.pageId)
      )
        client.viewport = undefined;
    }
    if (
      !session.project.pages
        .toArray()
        .includes(session.editor.state.currentPageId)
    )
      session.editor.state.currentPageId = session.project.pages.get(0);
    await session.cache();
    session.event("project.conflict", { conflict: conflictState(session) });
  } finally {
    loaded.project.doc.destroy();
  }
}
export function changed(session: ProjectSession, paths: string[]) {
  return session.textOperation(() => checkChanges(session, paths));
}
async function checkChanges(session: ProjectSession, paths: string[]) {
  if (!(await session.changedFiles()).length)
    return { reloaded: false, conflict: false };
  if (
    session.autosave.dirty ||
    [...session.runs.values()].some((run) => run.phase === "running")
  ) {
    session.conflicts = paths;
    session.autosave.paused = true;
    session.event("project.conflict", { conflict: conflictState(session) });
    return { reloaded: false, conflict: true };
  }
  await loadFromDisk(session);
  return { reloaded: true, conflict: session.mergeConflicts.length > 0 };
}
export async function resolveConflict(session: ProjectSession, choice: string) {
  if (choice === "load_disk") {
    await reloadDisk(session);
    return { conflict: conflictState(session) };
  }
  await session.save(true);
  session.conflicts = [];
  session.mergeConflicts = [];
  session.autosave.paused = false;
  session.autosave.dirty = false;
  const conflict = conflictState(session);
  session.event("project.conflict", { conflict });
  return { conflict };
}
