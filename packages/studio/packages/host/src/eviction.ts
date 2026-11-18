import type { ProjectSession } from "./session";

/**
 * State that only this session holds: unsaved edits (a running save keeps `dirty` set until it
 * finishes), a paused writer, or a file conflict waiting for the person's choice. Evicting any of
 * these would lose work, so such a session always stays loaded.
 */
export function holdsUnsettledState(session: ProjectSession): boolean {
  return (
    session.autosave.dirty ||
    session.autosave.paused ||
    session.conflicts.length > 0 ||
    session.mergeConflicts.length > 0
  );
}
