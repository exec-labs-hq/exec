import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

export interface ArtifactVersionEntry {
  id: string;
  number: number;
  createdAt: string;
  summary: string[];
  entry: string;
  files: string[];
}

export interface ArtifactListEntry {
  artifactId: string | null;
  slug: string;
  title: string;
  entry: string | null;
  currentVersion: number;
  files: string[];
  folder: string;
  updatedAt: string | null;
  draft: boolean;
  missing: boolean;
  /** Present only for an explanation (a lesson). Absent means an ordinary artifact. */
  kind?: 'explanation';
}

export interface ArtifactOpenSnapshot {
  artifactId: string;
  slug: string;
  title: string;
  draft: boolean;
  folder: string;
  entry: string | null;
  currentVersion: number;
  activeVersionId: string | null;
  servedVersionId: string | null;
  versions: ArtifactVersionEntry[];
  files: string[];
  updatedAt: string;
  /** Present only for an explanation (a lesson). Absent means an ordinary artifact. */
  kind?: 'explanation';
  /** Lets `artifactPageOpen` show this view in a page; null while the artifact has no HTML. */
  pageToken: string | null;
}

export interface ArtifactRef {
  artifactId: string;
  slug: string;
  title: string;
  draft: boolean;
  folder: string;
  updatedAt: string;
}

function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return isBrowserPreview
    ? Promise.reject(new Error('Artifacts are unavailable in the browser preview.'))
    : invokeFinite<T>(command, args);
}

export const artifactProjectCreate = (args: {
  thread_id: string;
  title: string;
  draft?: boolean;
}) => call<ArtifactRef>('artifact_project_create', args);

export const artifactProjectList = (args: {
  thread_id: string;
  draft?: boolean;
}) => call<{ artifacts: ArtifactListEntry[] }>('artifact_project_list', args);

export const artifactProjectOpen = (args: {
  thread_id: string;
  slug: string;
  artifact_id?: string;
  draft?: boolean;
  version_id?: string | null;
}) => call<ArtifactOpenSnapshot>('artifact_project_open', args);

export const artifactProjectReadFile = (args: {
  thread_id: string;
  slug: string;
  path: string;
  draft?: boolean;
  version_id?: string | null;
}) => call<{ path: string; content: string }>('artifact_project_read_file', args);

export const artifactProjectRename = (args: {
  thread_id: string;
  slug: string;
  title: string;
  draft?: boolean;
}) => call<ArtifactRef>('artifact_project_rename', args);

export const artifactProjectPublishDraft = (args: {
  thread_id: string;
  slug: string;
  title?: string;
}) => call<ArtifactRef>('artifact_project_publish_draft', args);

export const artifactProjectDiscardDraft = (args: {
  thread_id: string;
  slug: string;
  only_if_empty?: boolean;
}) => call<null>('artifact_project_discard_draft', args);

export const artifactProjectRestore = (args: {
  thread_id: string;
  slug: string;
  version_id: string;
  draft?: boolean;
}) => call<ArtifactVersionEntry>('artifact_project_restore', args);

/** Artifacts written to since `since` (unix seconds), saved and draft alike. */
export const artifactProjectChangedSince = (args: { thread_id: string; since: number }) =>
  call<{ artifacts: ArtifactListEntry[] }>('artifact_project_changed_since', args);

export const artifactProjectDuplicate = (args: {
  thread_id: string;
  slug: string;
  draft?: boolean;
}) => call<ArtifactRef>('artifact_project_duplicate', args);

export const artifactProjectReveal = (args: {
  thread_id: string;
  slug: string;
  draft?: boolean;
}) => call<null>('artifact_project_reveal', args);

export const artifactProjectCopyPath = (args: {
  thread_id: string;
  slug: string;
  draft?: boolean;
}) => call<string>('artifact_project_copy_path', args);

/** Logical pixels relative to the Console window, measured from a page's placeholder. */
export interface ArtifactPageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Show the view behind `token` in a native page over `rect`; resolves to the page's label. */
export const artifactPageOpen = (token: string, rect: ArtifactPageRect) =>
  call<string>('artifact_page_open', { token, rect });

/** Show another view of the same artifact (a new or restored version) in page `label`. */
export const artifactPageLoad = (label: string, token: string) =>
  call<null>('artifact_page_load', { label, token });

export const artifactPageReload = (label: string) => call<null>('artifact_page_reload', { label });

export const artifactPageSetBounds = (label: string, rect: ArtifactPageRect) =>
  call<null>('artifact_page_set_bounds', { label, rect });

export const artifactPageSetFrozen = (label: string, frozen: boolean) =>
  call<null>('artifact_page_set_frozen', { label, frozen });

/** A JPEG data URL of page `label`, shown in its place while app UI covers it. */
export const artifactPageSnapshot = (label: string) => call<string>('artifact_page_snapshot', { label });

export const artifactPagePrint = (label: string) => call<null>('artifact_page_print', { label });

export const artifactPageRelease = (label: string) => call<null>('artifact_page_release', { label });

export const artifactPagesSetTheme = (theme: 'light' | 'dark') =>
  call<null>('artifact_pages_set_theme', { theme });
