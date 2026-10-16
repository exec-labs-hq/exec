import type { ArtifactVersionEntry } from './contracts.js';

/** True when the tab pins a version that is not the newest one recorded. */
export function isHistoricalVersion(
  tabVersionId: string | null,
  versions: readonly ArtifactVersionEntry[],
): boolean {
  return tabVersionId !== null && versions.length > 0 && tabVersionId !== versions[versions.length - 1]?.id;
}
