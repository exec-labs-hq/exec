import type { SemanticTokenTone } from '../../../components/SemanticToken.js';

export type LibraryKind = 'file' | 'generation' | 'artifact' | 'canvas';
export type LibraryTab = 'overview' | 'files' | 'generation' | 'artifact' | 'canvas';
export type LibrarySaveState = 'saved' | 'draft';
export type LibraryStateFilter = 'all' | LibrarySaveState;
export type LibraryMediaFilter = 'all' | 'image' | 'video' | 'audio';

export interface LibraryLocation {
  key: string;
  repositoryId: string;
  repositoryName: string;
  threadId: string | null;
  threadIds?: readonly string[];
  name: string;
  path: string;
}

export interface LibraryItem {
  id: string;
  kind: LibraryKind;
  state: LibrarySaveState;
  locationKey: string;
  title: string;
  /** What to show instead of `title` when the file's own name says nothing, such as a generation's hash. */
  label?: string;
  durationMs?: number;
  relativePath: string;
  path?: string;
  updatedAt: number;
  objectId?: string;
  sourceCanvasId?: string;
  slug?: string;
  surface?: 'editor';
  tabId?: string;
  ownerThreadId?: string;
  open?: boolean;
  modified?: boolean;
  missing?: boolean;
  content?: string;
}

export interface LibraryFilters {
  repositoryId: string | null;
  tab: LibraryTab;
  query: string;
  state?: LibraryStateFilter;
  media?: LibraryMediaFilter;
}

export interface LibraryTabCounts {
  files: number;
  generation: number;
  artifact: number;
  canvas: number;
}

export interface LibraryStateCounts {
  all: number;
  saved: number;
  draft: number;
}

export type LibraryMediaCounts = Record<LibraryMediaFilter, number>;

export interface LibraryOverviewStats {
  projectCount: number;
  worktreeCount: number;
  fileCount: number;
  markdownCount: number;
  execCount: number;
  generationCount: number;
  draftGenerationCount: number;
  artifactCount: number;
  draftArtifactCount: number;
  canvasCount: number;
  draftCanvasCount: number;
}

export interface LibraryProjectGroup {
  repositoryId: string;
  repositoryName: string;
  branchName: string;
  items: LibraryItem[];
  fileCount: number;
  generationCount: number;
  artifactCount: number;
  canvasCount: number;
  updatedAt: number;
}

export interface LibrarySelection {
  counts: LibraryTabCounts;
  stateCounts: LibraryStateCounts;
  mediaCounts: LibraryMediaCounts;
  stats: LibraryOverviewStats;
  projectSummaries: LibraryProjectGroup[];
  recentItems: LibraryItem[];
  fileGroups: LibraryProjectGroup[];
  generationGroups: LibraryProjectGroup[];
  artifactGroups: LibraryProjectGroup[];
  canvasGroups: LibraryProjectGroup[];
}

export const libraryItemName = (item: LibraryItem): string => item.label ?? item.title;

export function resolveLibraryStateTokenTone(
  state: 'saved' | 'draft' | 'modified',
): SemanticTokenTone {
  return state === 'saved' ? 'neutral' : 'warning';
}
