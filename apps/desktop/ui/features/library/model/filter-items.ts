import { generationMedia } from './generation-media.js';
import type {
  LibraryFilters, LibraryItem, LibraryLocation, LibraryOverviewStats,
  LibraryMediaCounts, LibraryProjectGroup, LibrarySelection, LibraryStateCounts, LibraryTabCounts,
} from './types.js';
export type { LibraryMediaCounts, LibraryOverviewStats, LibraryProjectGroup, LibrarySelection, LibraryStateCounts, LibraryTabCounts };

const IMPORTANT_ROOT_FILES = new Set([
  'package.json', 'cargo.toml', 'pyproject.toml', 'go.mod', 'tsconfig.json', 'docker-compose.yml', 'docker-compose.yaml', 'tauri.conf.json',
]);
const IMPORTANT_STEMS = new Set([
  'readme', 'agents', 'claude', 'gemini', 'contributing', 'architecture', 'changelog', 'license', 'security', 'makefile', 'dockerfile',
]);

/** Native discovery normalizes Windows separators; Unix backslashes are literal filename characters. */
export const normalizeLibraryPath = (relativePath: string): string => relativePath.replace(/^\/+/, '');

export function isExecFile(item: LibraryItem): boolean {
  if (item.kind !== 'file') return false;
  const path = normalizeLibraryPath(item.relativePath);
  return Boolean(path) && (path === '.exec' || path.startsWith('.exec/') || path.toLocaleLowerCase().endsWith('.exe'));
}

export function isMarkdownFile(item: LibraryItem): boolean {
  if (item.kind !== 'file') return false;
  if (item.state === 'draft' && !item.relativePath) return true;
  const target = normalizeLibraryPath(item.relativePath || item.title).toLocaleLowerCase();
  return target.endsWith('.md') || target.endsWith('.mdx');
}

export function isImportantFile(item: LibraryItem): boolean {
  if (item.kind !== 'file') return false;
  const path = normalizeLibraryPath(item.relativePath);
  if (!path || path.startsWith('.exec/')) return false;
  const segments = path.split('/');
  const fileName = (segments[segments.length - 1] ?? '').toLocaleLowerCase();
  const stem = fileName.split('.')[0] ?? '';
  if (segments.length === 1 && (IMPORTANT_ROOT_FILES.has(fileName) || IMPORTANT_STEMS.has(stem))) return true;
  return segments.length <= 2 && (stem === 'readme' || stem === 'agents' || stem === 'claude' || stem === 'architecture');
}

const sortItems = (items: readonly LibraryItem[]): LibraryItem[] =>
  [...items].sort((a, b) => Number(Boolean(b.open)) - Number(Boolean(a.open)) || b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));

function groupByProject(items: readonly LibraryItem[], locations: readonly LibraryLocation[], includeEmpty = false): LibraryProjectGroup[] {
  const locationByKey = new Map(locations.map(loc => [loc.key, loc]));
  const groups = new Map<string, LibraryProjectGroup>();
  for (const loc of locations) {
    if (!groups.has(loc.repositoryId)) groups.set(loc.repositoryId, {
      repositoryId: loc.repositoryId, repositoryName: loc.repositoryName, branchName: loc.name, items: [], fileCount: 0, generationCount: 0, artifactCount: 0, canvasCount: 0, updatedAt: 0,
    });
  }
  for (const item of items) {
    const loc = locationByKey.get(item.locationKey);
    const group = loc ? groups.get(loc.repositoryId) : undefined;
    if (!group) continue;
    group.items.push(item);
    if (item.kind === 'file') group.fileCount += 1;
    else if (item.kind === 'generation') group.generationCount += 1;
    else if (item.kind === 'artifact') group.artifactCount += 1;
    else group.canvasCount += 1;
    if (item.updatedAt > group.updatedAt) group.updatedAt = item.updatedAt;
  }
  return [...groups.values()].filter(g => includeEmpty || g.items.length > 0)
    .map(g => ({ ...g, items: sortItems(g.items) })).sort((a, b) => a.repositoryName.localeCompare(b.repositoryName));
}

export function selectLibraryItems(items: readonly LibraryItem[], locations: readonly LibraryLocation[], filters: LibraryFilters): LibrarySelection {
  const locationByKey = new Map(locations.map(loc => [loc.key, loc]));
  const deduped = new Map<string, LibraryItem>();
  for (const item of items) {
    const loc = locationByKey.get(item.locationKey);
    if (!loc) continue;
    const norm = normalizeLibraryPath(item.relativePath);
    const key = item.kind === 'file' ? (norm ? `${loc.repositoryId}:file:${norm}` : `${item.locationKey}:draft:${item.id}`)
      : `${loc.repositoryId}:${item.kind}:${item.objectId ?? item.slug ?? item.id}`;
    const prev = deduped.get(key);
    if (!prev || (item.open && !prev.open) || (item.modified && !prev.modified) || (!prev.open && item.updatedAt > prev.updatedAt)) deduped.set(key, item);
  }
  const all = [...deduped.values()];
  const projectSummaries = groupByProject(all, locations, true);
  const query = filters.query.trim().toLocaleLowerCase();
  const scoped = all.filter(item => {
    const loc = locationByKey.get(item.locationKey);
    if (!loc || (filters.repositoryId && loc.repositoryId !== filters.repositoryId)) return false;
    return !query || [item.title, item.label ?? '', item.relativePath, loc.repositoryName, loc.name].some(v => v.toLocaleLowerCase().includes(query));
  });
  const [files, generations, artifacts, canvases] = [scoped.filter(i => i.kind === 'file'), scoped.filter(i => i.kind === 'generation'), scoped.filter(i => i.kind === 'artifact'), scoped.filter(i => i.kind === 'canvas')];
  const tabPool = filters.tab === 'generation' ? generations : filters.tab === 'artifact' ? artifacts : filters.tab === 'canvas' ? canvases : [];
  const stateFilter = filters.state ?? 'all';
  const mediaFilter = filters.media ?? 'all';
  const mediaCounts: LibraryMediaCounts = { all: generations.length, image: 0, video: 0, audio: 0 };
  for (const generation of generations) {
    const { kind } = generationMedia(generation.relativePath);
    if (kind !== 'file') mediaCounts[kind] += 1;
  }
  return {
    counts: { files: files.length, generation: generations.length, artifact: artifacts.length, canvas: canvases.length },
    mediaCounts,
    stateCounts: { all: tabPool.length, saved: tabPool.filter(i => i.state === 'saved').length, draft: tabPool.filter(i => i.state === 'draft').length },
    stats: { projectCount: projectSummaries.length, worktreeCount: locations.length, fileCount: all.filter(i => i.kind === 'file').length, markdownCount: all.filter(isMarkdownFile).length, execCount: all.filter(isExecFile).length, generationCount: all.filter(i => i.kind === 'generation').length, draftGenerationCount: all.filter(i => i.kind === 'generation' && i.state === 'draft').length, artifactCount: all.filter(i => i.kind === 'artifact').length, draftArtifactCount: all.filter(i => i.kind === 'artifact' && i.state === 'draft').length, canvasCount: all.filter(i => i.kind === 'canvas').length, draftCanvasCount: all.filter(i => i.kind === 'canvas' && i.state === 'draft').length },
    projectSummaries, recentItems: sortItems(all).slice(0, 8), fileGroups: groupByProject(files, locations),
    generationGroups: groupByProject(
      generations.filter(i => mediaFilter === 'all' || generationMedia(i.relativePath).kind === mediaFilter), locations,
    ),
    artifactGroups: groupByProject(artifacts.filter(i => stateFilter === 'all' || i.state === stateFilter), locations),
    canvasGroups: groupByProject(canvases.filter(i => stateFilter === 'all' || i.state === stateFilter), locations),
  };
}
