import { readTimeline, timelineReferencedSources } from "@exec-studio/project";
import { removeFile } from "@exec-studio/project/files";
import type { ProjectSession } from "../session";

/** Newest scene blobs kept for undo; older unreferenced ones are deleted. */
export const MOTION3D_UNDO_RETAIN = 64;

const written = new WeakMap<ProjectSession, string[]>();

/** Records a `.motion3d` blob this session created (never one that already existed). */
export function trackMotion3DBlob(session: ProjectSession, hash: string): void {
  const list = written.get(session) ?? [];
  if (!list.includes(hash)) list.push(hash);
  written.set(session, list);
}

/**
 * Hashes safe to delete now: created by this session, not referenced by the live timeline, and outside the
 * newest `retain` writes that undo can still reach. Pass `retain: 0` when the session is closing for good.
 */
export function planMotion3DSweep(session: ProjectSession, retain: number): string[] {
  const list = written.get(session);
  if (!list || list.length === 0) return [];
  const live = new Set(timelineReferencedSources(readTimeline(session.project.doc)).filter((s) => s.ext === "motion3d").map((s) => s.hash));
  const eligible = retain > 0 ? list.slice(0, Math.max(0, list.length - retain)) : [...list];
  const stale = eligible.filter((hash) => !live.has(hash));
  written.set(session, list.filter((hash) => !stale.includes(hash)));
  return stale;
}

export async function removeMotion3DBlobs(dir: string, hashes: readonly string[]): Promise<void> {
  await Promise.all(hashes.map((hash) => removeFile(dir, `media/${hash.slice(0, 2)}/${hash}.motion3d`).catch(() => undefined)));
}
