import type { OutputContentPart } from './output-content.js';
import type { FileMetadata } from '../../workspace/model/file-metadata.js';

interface WorkspaceTabBase<Kind extends string> {
  id: string;
  kind: Kind;
  title: string;
  /** A person-pinned tab stays first in its tab group for this workspace session. */
  pinned?: boolean;
  /** Key of the window holding this tab's content; the pane shows a return prompt meanwhile. Never persisted. */
  detachedWindow?: string;
  /** Original unpinned position, used only while a tab is pinned. */
  unpinnedIndex?: number;
  /**
   * A delegated worker tab the person has explicitly opened.
   *
   * Worker tabs open in the background so a delegation does not flood the strip,
   * and stay tucked behind their parent's badge until opened. Once the person
   * opens one, it becomes an ordinary, persistent tab: revealed worker tabs
   * coexist in the strip instead of replacing one another.
   */
  revealed?: boolean;
}

/** Pure tab-state helpers. The invariant is simple: one active tab always
 * exists, and the tab-strip `+` creates chat tabs only. */
export interface ChatWorkspaceTab extends WorkspaceTabBase<'chat'> {
  sessionId: string | null;
  /** Display snapshot until a delegated managed conversation is available. */
  workerOutcome?: TerminalWorkerOutcome;
  threadId: string | null;
  /** Every coding chat is a native Harness Host conversation. */
  harnessId: string | null;
  selectedModelId: string | null;
  /** True when started in Plan mode (no Studio or video MCP capabilities). */
  planning?: boolean;
  /**
   * Present only for a delegated worker's tab.
   *
   * A worker chat is an ordinary chat tab; this optional field is display-only
   * context (the worker's durable id and role) so the tab can show a parent and
   * role strip. It is never used to launch or resolve anything - native owns
   * the worker's identity - and an independently created chat leaves it absent,
   * so an old serialized tab deserializes unchanged.
   */
  delegation?: {
    workerId: string;
    roleName: string;
  };
}

export interface EditWorkspaceTab extends WorkspaceTabBase<'edit'> {
  /** Editor model identity. A filesystem path for workspace files; an owner-qualified non-file URI for personal results. */
  path: string;
  /** Path text shown in the editor header when `path` is not meant to be read. */
  displayPath?: string;
  /** A personal result read by identity through a native document capability, never by path. */
  personalDocument?: { thread_id: string; resource_id: string; claim: { worker_id: string; generation: number; report_revision: number } | null };
  /** Native content proof for conflict-safe personal saves. Runtime only. */
  personalSha256?: string;
  content: string | null;
  savedContent: string | null;
  language: string;
  dirty: boolean;
  readOnly: boolean;
  metadata: FileMetadata | null;
  error: string | null;
  hasErrors: boolean;
}

export interface DiffWorkspaceTab extends WorkspaceTabBase<'diff'> {
  path: string;
  relPath: string;
  worktreePath: string;
  mode: 'diff' | 'edit';
  original: string | null;
  content: string | null;
  savedContent: string | null;
  language: string;
  dirty: boolean;
  error: string | null;
  hasErrors: boolean;
}

/**
 * What a terminal tab starts.
 *
 * A discriminant, not a label or an executable name. Deciding "is this an
 * agent?" by inspecting a title would make a rename change what gets spawned.
 */
export type TerminalLaunch =
  | { kind: 'shell' }
  | {
      kind: 'agent';
      /** Opaque catalog id. The only launch input the renderer supplies. */
      agentId: string;
      /** Snapshot for display while the tab is open. Never used to launch. */
      agentName: string;
      icon: string;
      /**
       * A first message this agent is started with, where its vendor documents
       * an interactive prompt form. Consumed by the first spawn.
       */
      prompt?: string;
    }
  | {
      kind: 'agent-session';
      /** Opaque, process-local, minted by native code after revalidation. */
      ticketId: string;
      /** Snapshot for display while the tab is open. Never used to launch. */
      agentName: string;
      icon: string;
    }
  | {
      kind: 'worker';
      workerId?: string;
      roleId: string;
      roleName: string;
      ptyId: string | null;
      title?: string;
    };

/** Durable, bounded facts needed to reopen a settled delegated terminal. */
export interface TerminalWorkerOutcome {
  liveness: 'queued' | 'starting' | 'working' | 'waiting_for_children' | 'needs_parent' | 'quiet' | 'ready' | 'stopping' | 'stopped' | 'failed';
  failureCode: string | null;
  report: string | null;
  reportSource?: 'explicit' | 'fallback' | null;
  reportRevision?: number | null;
}

export interface TerminalWorkspaceTab extends WorkspaceTabBase<'terminal'> {
  /** Runtime-only explicit delivery intent. Never serialized or replayed after reload. */
  startOnRetain?: true;
  /** Archive stops the process; opening its saved tab must not launch a replacement. */
  pausedByArchive?: true;
  /** Stable worktree-local terminal slot. */
  slotId: string;
  /** Immutable owner of the PTY and its worktree. */
  threadId: string;
  /** Display-only worktree path. Rust derives the actual cwd from threadId. */
  cwd: string;
  launch: TerminalLaunch;
  workerOutcome?: TerminalWorkerOutcome;
  delegation?: {
    workerId: string;
    roleName: string;
  };
}

/**
 * A free-form Markdown draft in the workspace.
 *
 * The file is created before this tab opens, then all saves retain the same
 * native path. Closing a dirty tab still asks before discarding its unsaved
 * in-memory changes.
 */
export interface MarkdownWorkspaceTab extends WorkspaceTabBase<'markdown'> {
  /**
   * The file this canvas edits, or null while it is still a draft.
   *
   * New documents used to be written to disk the moment the menu item was
   * clicked, which left a worktree full of empty `untitled-N.md` files that
   * nobody asked for and everybody had to clean up. A document now exists on
   * disk from its first save, and until then this is null - which is also the
   * one thing every caller has to handle, rather than a path that looks real
   * and points at nothing.
   */
  path: string | null;
  /** Stable owner used by native file creation and rename validation. */
  threadId: string;
  content: string;
  savedContent: string;
  /** Null for the same reason as `path`: there is no file to describe yet. */
  metadata: FileMetadata | null;
}

/** A Markdown tab that exists on disk, which is what most callers need. */
export type SavedMarkdownWorkspaceTab = MarkdownWorkspaceTab & {
  path: string;
  metadata: FileMetadata;
};

/**
 * A read-only view of transcript content, opened from a tool call.
 *
 * This is deliberately not an `EditWorkspaceTab`. An edit tab is keyed by a
 * filesystem path and carries save and dirty-buffer machinery; tool output has
 * no path and must never reach that code. Its identity is the content block it
 * came from, which is also what keeps repeat clicks from stacking up tabs.
 */
/**
 * A first-party browser surface opened in the workspace.
 *
 * The tab holds only durable identity: a stable `webviewLabel` that Rust binds
 * one native child webview to, and the last-known `url` shown in the address
 * bar. Everything else a browser knows - title, loading, whether back/forward
 * are available - is live surface state that arrives over events and is never
 * persisted or inferred from the title. A browser tab is intentionally
 * ephemeral (excluded from serialization), so its `webviewLabel` is minted once
 * per open and never resurrected across a restart.
 */
export interface BrowserWorkspaceTab extends WorkspaceTabBase<'browser'> {
  /** The native child webview bound to this tab. Stable for the tab's life. */
  webviewLabel: string;
  /** Last-known address shown in the URL bar. Live state comes from events. */
  url: string;
  /** An active agent owns this page while it remains in the native tab budget. */
  agentOwned?: boolean;
  /** True while the page lives in its own window; the tab keeps its place. */
  detached?: boolean;
}

/**
 * A live computer screen mirror surface opened in the workspace.
 *
 * Ephemeral (excluded from serialization): connects to the local macOS screen
 * stream and renders agent cursor actions in real-time.
 */
/**
 * Durable project identity only; native owns filesystem and authentication.
 *
 * One Studio project is open in at most one tab, and the tab's `surface` picks how it is shown: the
 * design canvas (absent) or the video editor. The two share the project lifecycle (session, draft,
 * save, rename, close), so they share this type rather than duplicating it.
 */
export interface CanvasWorkspaceTab extends WorkspaceTabBase<'canvas'> {
  projectId: string;
  slug: string;
  /** Absent means the design canvas; `editor` shows the project's timeline editor instead. */
  surface?: 'editor';
  /** Unsaved: the folder lives in the drafts cache, never in the worktree, until the person saves (contracts 11.11). Absent means saved. */
  draft?: boolean;
  threadId: string;
  /** Native granted view-only access (an archived personal chat). Absent means the ordinary writable canvas. */
  readOnly?: boolean;
  pageId: string | null;
  /** True while the canvas is open in its own window; the tab keeps its place. Never persisted. */
  detached?: boolean;
}

/**
 * A video preview of a canvas's timeline, opened as its own tab so it can sit in a split or move to
 * its own window with the ordinary tab detach. It names the canvas it plays and nothing else: the
 * tab holds no project session, never persists, and is rebuilt from the canvas that opened it.
 */
export interface PreviewWorkspaceTab extends WorkspaceTabBase<'preview'> {
  projectId: string;
  slug: string;
  threadId: string;
  /** Mirrors the canvas tab: an unsaved canvas lives in the drafts cache until it is saved. */
  draft?: boolean;
}

/** Durable HTML artifact identity; native owns `artifacts/<slug>/` and `.exec/artifacts/<slug>/`. */
export interface ArtifactWorkspaceTab extends WorkspaceTabBase<'artifact'> {
  artifactId: string;
  slug: string;
  /** True while the artifact lives in the drafts folder prior to saving into the repository. */
  draft?: boolean;
  threadId: string;
  /** Native granted view-only access (an archived personal chat). Absent means the ordinary writable artifact. */
  readOnly?: boolean;
  versionId: string | null;
}

export interface ComputerWorkspaceTab extends WorkspaceTabBase<'computer'> {
  /** Target application being operated, if scoped. */
  targetApp?: string;
  /** Agent or entity currently operating the computer. */
  agentName?: string;
  /** Optional stream endpoint override. */
  streamUrl?: string;
}

export interface OutputWorkspaceTab extends WorkspaceTabBase<'output'> {
  parts?: readonly OutputContentPart[];
  /** Stable identity of the source block: one tab per block, forever. */
  blockId: string;
  conversationId: string;
  /** Inline body, already unwrapped. Null when the body must be streamed. */
  body: string | null;
  /** Set when the payload lives in the artifact store rather than inline. */
  artifactId: string | null;
  language: string;
  mediaType: string | null;
  byteCount: number | null;
}
