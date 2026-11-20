import { computeAllLayouts } from "@exec-studio/core/layout";
import { readGenerations, readProject } from "@exec-studio/project";
import { recoverCache } from "./cache";
import { recoverInterrupted } from "./ops/generation-recovery";
import { ProjectSession, type HostEvent } from "./session";
import { ValidatedSessionDocument } from "./validated-session-document";
import { verifyNativeTarget, type NativeTarget } from "./native-target";
import { refreshSessionConnectors } from "./ops/drawing/connectors";

export async function loadSession(
  dir: string,
  wiringDir: string,
  blobDir: string,
  emit: (event: HostEvent) => void,
  readOnly = false,
  nativeTarget?: NativeTarget,
) {
  const text = await readProject(dir);
  try {
    verifyNativeTarget(text.project, nativeTarget);
  } catch (error) {
    text.project.doc.destroy();
    throw error;
  }
  await readGenerations(wiringDir, text.project);
  const cached = readOnly || text.conflicts.length
    ? undefined
    : await recoverCache(wiringDir, text.project, text.fileHashes, dir);
  if (cached) text.project.doc.destroy();
  let admission: ValidatedSessionDocument | undefined;
  let session: ProjectSession;
  try {
    admission = cached ?? new ValidatedSessionDocument(text.project);
    session = new ProjectSession(
      admission,
      dir,
      wiringDir,
      blobDir,
      text.fileHashes,
      emit,
      readOnly,
    );
  } catch (error) {
    if (admission) admission.destroy();
    else text.project.doc.destroy();
    throw error;
  }
  session.mergeConflicts = text.conflicts;
  if (!readOnly && (cached || text.legacyManifest)) session.autosave.changed();
  // Fresh load only: interrupted purchases fail safely and are never retried (contracts 13.2).
  recoverInterrupted(session);
  computeAllLayouts(session.editor.graph);
  refreshSessionConnectors(session);
  session.binding.flush();
  return session;
}
