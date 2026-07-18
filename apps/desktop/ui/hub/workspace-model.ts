/**
 * workspace-model.ts — the hub's local, in-memory workspace data (v1 shell).
 * Defines: Project / Repository / VoiceThread and the Artifact vocabulary the
 * editor renders, plus the initial-state seam.
 * Why: the IDE redesign ships the command-center rail + artifact editor BEFORE
 * a real project/repo/git data model exists (that persistence is a follow-up
 * feature — see the Technical PRD non-goals). This module is the single place
 * that shape lives, so swapping in a real data source later touches one file.
 * How it fits: HubApp seeds state from getInitialWorkspace(); the Sidebar and
 * WorkspaceEditor render whatever is present, always with honest empty states.
 *
 * Honesty rule: the real app starts EMPTY (no fake projects). Only the browser
 * design harness (`make design` / `npm run dev`, never Tauri) seeds SAMPLE_*
 * so the populated IDE can be iterated on without a backend.
 */

/** A grouping of repositories/threads (e.g. a product or client). */
export interface Project {
  id: string;
  name: string;
  /** Optional accent dot color (any CSS color); falls back to a neutral dot. */
  color?: string;
}

/** A repository the user can point a voice thread at. */
export interface Repository {
  id: string;
  name: string;
  branch?: string;
  projectId?: string;
}

/** A voice thread = a persistent named IDE workspace (NOT a chat conversation).
 * `lastActive` orders Recents; `pinned` promotes it into the Pinned group. */
export interface VoiceThread {
  id: string;
  title: string;
  repoId?: string;
  lastActive: number;
  pinned?: boolean;
}

/** Everything the rail + editor read. All lists may be empty (honest states). */
export interface Workspace {
  projects: Project[];
  repositories: Repository[];
  threads: VoiceThread[];
}

// --- artifacts (what the editor renders instead of a chat transcript) -----------

/** A task the voice session produced or is working on. */
export interface TaskArtifact {
  id: string;
  title: string;
  status: 'todo' | 'doing' | 'done';
}

/** A generated/edited code file surfaced as an artifact. */
export interface CodeArtifact {
  id: string;
  path: string;
  language: string;
  /** A short excerpt shown in the editor panel (not the whole file). */
  excerpt: string;
}

/** The static (non-live) artifacts for the active thread. Tool executions and
 * the execution timeline are LIVE (event-driven) and live in the editor, not
 * here. Empty in the real app until a data model lands. */
export interface ThreadArtifacts {
  tasks: TaskArtifact[];
  code: CodeArtifact[];
}

export function emptyArtifacts(): ThreadArtifacts {
  return { tasks: [], code: [] };
}

/** The empty workspace — the real app's honest starting point. */
export function emptyWorkspace(): Workspace {
  return { projects: [], repositories: [], threads: [] };
}

// --- design-harness sample data (dev-only, never shipped in the Tauri app) ------

const now = Date.now();
const MIN = 60_000;

/** A believable populated IDE for browser design iteration only. */
export const SAMPLE_WORKSPACE: Workspace = {
  projects: [
    { id: 'p-tune', name: 'tune-rpa', color: '#f0662e' },
    { id: 'p-vox', name: 'vox', color: '#7b87f5' },
  ],
  repositories: [
    { id: 'r-tune', name: 'tune-rpa', branch: 'st-georges', projectId: 'p-tune' },
    { id: 'r-vox', name: 'vox', branch: 'main', projectId: 'p-vox' },
  ],
  threads: [
    { id: 't-ide', title: 'Voice-based IDE user flow', repoId: 'r-vox', lastActive: now - 3 * MIN, pinned: true },
    { id: 't-intro', title: 'Professional self-introduction', repoId: 'r-tune', lastActive: now - 40 * MIN, pinned: true },
    { id: 't-models', title: 'Comparing AI models for UI creation', repoId: 'r-vox', lastActive: now - 90 * MIN },
    { id: 't-enter', title: 'useEnterSubmit hook refactor', repoId: 'r-tune', lastActive: now - 200 * MIN },
  ],
};

/** A file/folder node for the right-hand file panel (mirrors an IDE tree). */
export interface FileNode {
  name: string;
  /** Stable repository-relative identity used to deduplicate opened file tabs. */
  path: string;
  kind: 'folder' | 'file';
  /** Language/badge hint for files (ts/js/json/git/md). */
  badge?: string;
  /** Optional read-only design-harness preview; real file loading is still in development. */
  content?: string;
}

/** Sample file tree for the right panel under the design harness. */
export const SAMPLE_FILES: FileNode[] = [
  { name: '.context', path: '.context', kind: 'folder' },
  { name: 'app', path: 'app', kind: 'folder' },
  { name: 'components', path: 'components', kind: 'folder' },
  { name: 'hooks', path: 'hooks', kind: 'folder' },
  { name: 'lib', path: 'lib', kind: 'folder' },
  { name: 'public', path: 'public', kind: 'folder' },
  { name: 'types', path: 'types', kind: 'folder' },
  { name: '.gitignore', path: '.gitignore', kind: 'file', badge: 'git' },
  { name: 'components.json', path: 'components.json', kind: 'file', badge: 'json' },
  {
    name: 'constants.ts',
    path: 'constants.ts',
    kind: 'file',
    badge: 'ts',
    content: "export const APP_NAME = 'Vox';\nexport const DEFAULT_BRANCH = 'main';",
  },
  { name: 'eslint.config.mjs', path: 'eslint.config.mjs', kind: 'file', badge: 'js' },
  { name: 'package.json', path: 'package.json', kind: 'file', badge: 'json' },
];

export function getSampleFiles(): FileNode[] {
  return isBrowserDev() && !forceEmpty() ? SAMPLE_FILES : [];
}

/** Sample artifacts for the browser design harness only. */
export const SAMPLE_ARTIFACTS: ThreadArtifacts = {
  tasks: [
    { id: 'k1', title: 'Wire the Work/Code workspace switcher', status: 'done' },
    { id: 'k2', title: 'Dock the voice pill into the IDE on focus', status: 'doing' },
    { id: 'k3', title: 'Render tool executions as artifacts', status: 'doing' },
    { id: 'k4', title: 'Add repository + model selectors to the capsule', status: 'todo' },
  ],
  code: [
    {
      id: 'c1',
      path: 'hooks/use-enter-submit.ts',
      language: 'ts',
      excerpt:
        'export function useEnterSubmit() {\n  const formRef = useRef<HTMLFormElement>(null);\n  const onKeyDown = (e) => {\n    if (e.key === "Enter" && !e.shiftKey) {\n      formRef.current?.requestSubmit();\n      e.preventDefault();\n    }\n  };\n  return { formRef, onKeyDown };\n}',
    },
  ],
};

/** True only under the browser design harness (DEV build + no Tauri runtime). */
function isBrowserDev(): boolean {
  return import.meta.env.DEV && !('__TAURI_INTERNALS__' in window);
}

/** Dev affordance: `/hub/?empty` forces the real-app EMPTY state in the browser
 * harness so the honest empty states can be reviewed without a Tauri build. */
function forceEmpty(): boolean {
  return isBrowserDev() && new URLSearchParams(window.location.search).has('empty');
}

/** Seed the hub's workspace: empty in the real app, sample data in the browser
 * design harness. Same guard the dev harnesses use (DEV build + no Tauri). */
export function getInitialWorkspace(): Workspace {
  return isBrowserDev() && !forceEmpty() ? SAMPLE_WORKSPACE : emptyWorkspace();
}

/** Static artifacts for the editor: empty in the real app, sample under dev. */
export function getInitialArtifacts(): ThreadArtifacts {
  return isBrowserDev() && !forceEmpty() ? SAMPLE_ARTIFACTS : emptyArtifacts();
}
