import type { ProjectDoc } from '@exec-studio/sync';
import type { PlanMediaEntry } from 'exec-video/model';
import { snapshotMediaRecord } from '../../model/media-policy.js';

export interface ProjectMediaSnapshot {
  readonly entries: Record<string, PlanMediaEntry>;
  readonly hashes: Set<string>;
  readonly bytes: Map<string, number>;
}

export function readProjectMediaEntries(
  project: ProjectDoc,
  proxyReadyHashes: ReadonlySet<string>,
): ProjectMediaSnapshot {
  const entries: Record<string, PlanMediaEntry> = {};
  const hashes = new Set<string>();
  const bytes = new Map<string, number>();
  for (const [hash, entry] of project.media.entries()) {
    const rec = snapshotMediaRecord(hash, entry);
    if (!rec) continue;
    hashes.add(hash);
    bytes.set(hash, rec.bytes);
    entries[hash] = {
      ext: rec.ext,
      ...(rec.durationMs !== undefined ? { durationMs: rec.durationMs } : {}),
      ...(rec.width > 0 ? { w: rec.width } : {}),
      ...(rec.height > 0 ? { h: rec.height } : {}),
      ...(rec.hasAudio !== undefined ? { hasAudio: rec.hasAudio } : {}),
      proxyReady: proxyReadyHashes.has(hash),
    };
  }
  return { entries, hashes, bytes };
}
