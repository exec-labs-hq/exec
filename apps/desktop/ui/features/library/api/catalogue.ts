import { artifactProjectList } from '../../../platform/tauri/artifacts.js';
import { readWorkspaceFile } from '../../../platform/tauri/files/content.js';
import { studioProjectList } from '../../../platform/tauri/studio/projects.js';
import { listLibraryFiles, listLibraryGenerations } from '../../../platform/tauri/library.js';
import type { LibraryLocation } from '../model/types.js';
import { libraryObjectKey, type LibraryCandidate } from '../model/merge-tabs.js';

export async function readLibraryFilePreview(path: string): Promise<string> {
  const response = await readWorkspaceFile(path);
  return response.content;
}

export interface CatalogueResult {
  items: LibraryCandidate[];
  errors: string[];
  truncated: boolean;
}
type Job = () => Promise<void>;

/** All provider calls share three slots. */
export async function runCatalogueJobs(jobs: readonly Job[], isCurrent: () => boolean): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, async () => {
    while (isCurrent() && next < jobs.length) await jobs[next++]!();
  }));
}

export async function loadLibraryCatalogue(
  locations: readonly LibraryLocation[],
  isCurrent: () => boolean,
): Promise<CatalogueResult> {
  const result: CatalogueResult = { items: [], errors: [], truncated: false };
  const jobs: Job[] = [];
  for (const location of locations) {
    const error = (provider: string) =>
      result.errors.push(`${location.repositoryName} / ${location.name}: ${provider} could not be loaded.`);
    jobs.push(async () => {
      try {
        const response = await listLibraryFiles({ repositoryId: location.repositoryId, threadId: location.threadId });
        if (!isCurrent()) return;
        result.truncated ||= response.truncated;
        if (response.unavailable) error('Files');
        for (const file of response.files) {
          if (/^(artifacts|canvases|editor)\/([^/]+)\/(artifact|canvas)\.json$/.test(file.relativePath)) {
            continue;
          }
          result.items.push({
            id: JSON.stringify([location.key, 'file', file.relativePath]),
            kind: 'file',
            state: 'saved',
            locationKey: location.key,
            title: file.name,
            relativePath: file.relativePath,
            ...(file.path ? { path: file.path } : {}),
            updatedAt: file.updatedAt,
          });
        }
      } catch {
        if (isCurrent()) error('Files');
      }
    });
    jobs.push(async () => {
      try {
        const response = await listLibraryGenerations({ repositoryId: location.repositoryId, threadId: location.threadId });
        if (!isCurrent()) return;
        result.truncated ||= response.truncated;
        if (response.unavailable) error('Generations');
        for (const row of response.generations) {
          result.items.push({
            id: libraryObjectKey(location.key, 'generation', row.id),
            kind: 'generation',
            state: row.draft ? 'draft' : 'saved',
            locationKey: location.key,
            title: row.name,
            ...(row.canvasTitle ? { label: row.canvasTitle } : {}),
            ...(row.durationMs ? { durationMs: row.durationMs } : {}),
            relativePath: row.relativePath,
            path: row.path,
            updatedAt: row.updatedAt,
            objectId: row.id,
            ...(row.canvasId ? { sourceCanvasId: row.canvasId } : {}),
            ...(row.threadId ? { ownerThreadId: row.threadId } : {}),
          });
        }
      } catch {
        if (isCurrent()) error('Generations');
      }
    });
    if (!location.threadId) continue;
    const threadId = location.threadId;
    for (const draft of [false, true]) {
      jobs.push(async () => {
        try {
          const response = await artifactProjectList({ thread_id: threadId, draft });
          if (!isCurrent()) return;
          result.truncated ||= response.artifacts.length >= 1_000;
          for (const row of response.artifacts) {
            result.items.push({
              id: libraryObjectKey(location.key, 'artifact', row.artifactId ?? `${draft}:${row.slug}`),
              kind: 'artifact',
              state: draft ? 'draft' : 'saved',
              locationKey: location.key,
              title: row.title,
              relativePath: draft ? `.exec/artifacts/${row.slug}` : `artifacts/${row.slug}`,
              updatedAt: Date.parse(row.updatedAt ?? '') || 0,
              objectId: row.artifactId ?? undefined,
              slug: row.slug,
              missing: row.missing,
              emptyAllocation: draft && !row.missing && row.currentVersion === 0,
            });
          }
        } catch {
          if (isCurrent()) error(`${draft ? 'Draft' : 'Saved'} artifacts`);
        }
      });
      jobs.push(async () => {
        try {
          const response = await studioProjectList({ thread_id: threadId, draft });
          if (!isCurrent()) return;
          result.truncated ||= response.projects.length >= 1_000;
          for (const row of response.projects) {
            const editor = row.surface === 'editor';
            result.items.push({
              id: libraryObjectKey(location.key, 'canvas', row.projectId ?? `${draft}:${row.slug}`),
              kind: 'canvas',
              state: draft ? 'draft' : 'saved',
              locationKey: location.key,
              title: row.title,
              relativePath: draft
                ? `${editor ? '.exec/editor' : '.exec/design'}/${row.slug}`
                : `${editor ? 'editor' : 'canvases'}/${row.slug}`,
              ...(editor ? { surface: 'editor' as const } : {}),
              updatedAt: Date.parse(row.updatedAt ?? '') || 0,
              objectId: row.projectId,
              slug: row.slug,
              missing: row.missing,
            });
          }
        } catch {
          if (isCurrent()) error(`${draft ? 'Draft' : 'Saved'} canvases`);
        }
      });
    }
  }
  await runCatalogueJobs(jobs, isCurrent);
  const objectFolders = new Set(
    result.items
      .filter(item => (item.kind === 'artifact' || item.kind === 'canvas') && item.state === 'saved' && item.slug)
      .map(item => JSON.stringify([
        item.locationKey,
        `${item.kind === 'artifact' ? 'artifacts' : item.surface === 'editor' ? 'editor' : 'canvases'}/${item.slug}`,
      ])),
  );
  result.items = result.items.filter(item => {
    if (item.kind !== 'file') return true;
    const folder = item.relativePath.split('/').slice(0, 2).join('/');
    return !objectFolders.has(JSON.stringify([item.locationKey, folder]));
  });
  return result;
}
