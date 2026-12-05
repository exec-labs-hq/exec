/**
 * The one renderer catalog for resource-like tabs (documents, diffs, output,
 * Browser, Canvas, Artifact, Computer, Preview).
 *
 * The workspace tab adapter and the personal task resource panel both render
 * through this component, so a viewer cannot drift between hosts.
 */
import type { WorkspaceFileLinkPort } from '../../conversations/transcript/public.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LazySurfaceBoundary, lazyWithRetry, PaneLoadingFallback } from '../../../components/LazySurface.js';
import { LargeFileView } from '../documents/large-file/public.js';
import { MarkdownDocumentView } from '../documents/markdown/public.js';
import { OutputView } from '../documents/output/public.js';
import { DocumentView } from '../documents/reader/public.js';
import { BrowserView } from '../browser/public.js';
import { ComputerView } from '../computer/public.js';
import { DetachedWindowPane } from '../../../components/standalone-window/DetachedWindowPane.js';
import type { CanvasViewProps, EditorViewProps } from '../../studio/public.js';
import { ArtifactView } from '../../artifacts/public.js';
import { isEditorSurface } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type {
  ArtifactWorkspaceTab, BrowserWorkspaceTab, CanvasWorkspaceTab, ComputerWorkspaceTab, DiffWorkspaceTab,
  EditWorkspaceTab, MarkdownWorkspaceTab, OutputWorkspaceTab, PreviewWorkspaceTab,
} from '../../../entities/workspace-tab/model/types.js';

const LazyCodeEditor = lazyWithRetry(async () => ({
  default: (await import('../documents/code/public.js')).CodeEditor,
}));
const LazyDiffView = lazyWithRetry(async () => ({
  default: (await import('../diffs/public.js')).DiffView,
}));
const LazyCanvasView = lazyWithRetry(async () => ({
  default: (await import('../../studio/canvas-view-public.js')).CanvasView,
}));
const LazyEditorView = lazyWithRetry(async () => ({
  default: (await import('../../studio/editor-view-public.js')).EditorView,
}));
const LazyPreviewTab = lazyWithRetry(async () => ({
  default: (await import('../../studio/timeline/preview-tab-public.js')).PreviewTab,
}));

export type WorkspaceResourceTab =
  | EditWorkspaceTab | DiffWorkspaceTab | MarkdownWorkspaceTab | OutputWorkspaceTab
  | BrowserWorkspaceTab | ComputerWorkspaceTab | CanvasWorkspaceTab | ArtifactWorkspaceTab | PreviewWorkspaceTab;

export const RESOURCE_TAB_KINDS: readonly WorkspaceResourceTab['kind'][] =
  ['edit', 'diff', 'markdown', 'output', 'browser', 'computer', 'canvas', 'artifact', 'preview'];

export function isWorkspaceResourceTab(tab: { kind: string }): tab is WorkspaceResourceTab {
  return (RESOURCE_TAB_KINDS as readonly string[]).includes(tab.kind);
}

export interface WorkspaceResourceContentAdapterProps {
  tab: WorkspaceResourceTab;
  isVisible?: boolean;
  /** A Task owns the native page beyond a viewer switch. Its host releases it on teardown. */
  taskBrowserPage?: boolean;
  worktreePath: string | null;
  bottomInset: number;
  documentResult?: import('../documents/agent/model/contracts.js').DocumentAgentResult;
  agentOwnedDocumentId: string | null;
  workspaceFileLinks?: WorkspaceFileLinkPort;
  onCompose?: (prompt: string) => void;
  onMarkdownChange?: (tab: MarkdownWorkspaceTab, content: string) => void;
  onMarkdownSave?: (tabId: string, title: string) => Promise<void>;
  onEditDiagnosticsChange: (tab: EditWorkspaceTab, hasErrors: boolean) => void;
  onEditChange: (tab: EditWorkspaceTab, content: string) => void;
  onEditSave: (tab: EditWorkspaceTab) => Promise<void>;
  onDiffModeChange?: (tab: DiffWorkspaceTab, mode: 'diff' | 'edit') => void;
  onDiffChange?: (tab: DiffWorkspaceTab, content: string) => void;
  onDiffSave?: (tab: DiffWorkspaceTab) => Promise<void>;
  onActivateCanvas?: (tabId: string) => void;
  onCloseCanvas?: (tabId: string) => void;
  onPopOutCanvas?: (tabId: string) => void;
  onReturnCanvas?: (tabId: string) => void;
  onIsCanvasFocused?: (tabId: string) => boolean;
  onCanvasFocusPrompt?: CanvasViewProps['onFocusPrompt'];
  onOpenCanvas?: CanvasViewProps['onOpenCanvas'];
  /** A canvas's way to its preview tab; a surface without a tab strip leaves it out. */
  editorPreview?: EditorViewProps['preview'];
  onOpenArtifact?: (slug: string, artifactId?: string, draft?: boolean) => Promise<string | null>;
  onRenameArtifact?: (tabId: string, title: string) => Promise<void>;
  onSaveArtifactDraft?: (tabId: string, title?: string) => Promise<unknown>;
  onDuplicateArtifact?: (tabId: string) => Promise<void>;
  onSelectArtifactVersion?: (tabId: string, versionId: string | null) => void;
  onRestoreArtifactVersion?: (tabId: string, versionId: string) => Promise<void>;
  onNavigate: (target: string) => void;
  onBrowserPageChange?: (tabId: string, page: { url: string; title: string }) => void;
  onOpenBrowserUrl?: (url: string) => void;
}

function ResourceUnsupported(): React.JSX.Element {
  return <p className="px-4 py-6 type-caption text-muted-foreground">This result cannot be shown here.</p>;
}

export function WorkspaceResourceContentAdapter({
  tab, isVisible = true, taskBrowserPage = false, worktreePath, bottomInset, documentResult, agentOwnedDocumentId, workspaceFileLinks, onCompose,
  onMarkdownChange, onMarkdownSave, onEditDiagnosticsChange, onEditChange, onEditSave,
  onDiffModeChange, onDiffChange, onDiffSave,
  onActivateCanvas, onCloseCanvas, onPopOutCanvas, onReturnCanvas, onIsCanvasFocused, onCanvasFocusPrompt, onOpenCanvas, editorPreview,
  onOpenArtifact, onRenameArtifact, onSaveArtifactDraft, onDuplicateArtifact, onSelectArtifactVersion, onRestoreArtifactVersion,
  onNavigate, onBrowserPageChange, onOpenBrowserUrl,
}: WorkspaceResourceContentAdapterProps): React.JSX.Element {
  if (tab.kind === 'markdown') {
    if (!onMarkdownChange || !onMarkdownSave) return <ResourceUnsupported />;
    return <MarkdownDocumentView key={tab.id} tab={tab} agentOwned={tab.id === agentOwnedDocumentId} result={documentResult} bottomInset={bottomInset} onChange={(content) => onMarkdownChange(tab, content)} onSave={(title) => onMarkdownSave(tab.id, title)} onOpenLink={onOpenBrowserUrl ?? workspaceFileLinks?.openBrowserUrl} />;
  }
  if (tab.kind === 'edit' && tab.metadata?.mode === 'large-readonly' && !tab.personalDocument) return <LargeFileView metadata={tab.metadata} />;
  // A file that cannot be edited as text is not a dead end. It is a document:
  // classified from its bytes and either rendered, or explained in one sentence
  // with a way forward. See editor/document/.
  //
  // Two different reasons arrive here. `binary` means the bytes are not text,
  // which is every PDF, image and Office file. `metadata-only` means the bytes
  // are text but there are too many of them, which is a size problem wearing a
  // format problem's clothing, so it is flagged rather than left to be guessed
  // at from the extension.
  if (tab.kind === 'edit' && tab.metadata && (tab.personalDocument || ['metadata-only', 'binary'].includes(tab.metadata.mode))) {
    return tab.personalDocument
      ? <DocumentView key={tab.id} path="" personal={tab.personalDocument} displayName={tab.title} oversizeText={tab.metadata.mode !== 'binary'} />
      : <DocumentView key={tab.metadata.path} path={tab.metadata.path} oversizeText={tab.metadata.mode === 'metadata-only'} />;
  }
  if (tab.kind === 'edit') {
    return (
      <LazySurfaceBoundary resetKeys={[tab.id]} fallback={<PaneLoadingFallback label="Loading editor" />}>
        <LazyCodeEditor tab={tab} worktreePath={worktreePath} bottomInset={bottomInset} onDiagnosticsChange={(hasErrors) => onEditDiagnosticsChange(tab, hasErrors)} onChange={(content) => onEditChange(tab, content)} onSave={(content) => onEditSave(content === undefined ? tab : { ...tab, content })} />
      </LazySurfaceBoundary>
    );
  }
  if (tab.kind === 'output') return <OutputView tab={tab} bottomInset={bottomInset} />;
  if (tab.kind === 'browser') {
    return (
      <BrowserView
        key={tab.id}
        tab={tab}
        isVisible={isVisible}
        taskPage={taskBrowserPage}
        onOpenSettings={() => onNavigate('settings:browser')}
        onNewProfile={() => onNavigate('settings:browser:import')}
        onPageChange={(page) => onBrowserPageChange?.(tab.id, page)}
      />
    );
  }
  if (tab.kind === 'canvas') {
    if (!onActivateCanvas || !onCloseCanvas || !onIsCanvasFocused) {
      return (
        <div className="flex h-full items-center justify-center type-caption text-muted-foreground">
          <ErrorNotice title="Canvas could not be opened." />
          <span>Canvas unavailable.</span>
        </div>
      );
    }
    if (tab.detached) {
      return <DetachedWindowPane detail={tab.title} onReturn={() => onReturnCanvas?.(tab.id)} />;
    }
    if (isEditorSurface(tab)) {
      return (
        <LazySurfaceBoundary resetKeys={[tab.id, tab.projectId, tab.surface]} title="Video editor ran into a problem" fallback={<PaneLoadingFallback label="Loading video editor" visuallyHidden />}>
          <LazyEditorView key={tab.id} tab={tab} bottomInset={bottomInset} onActivate={onActivateCanvas} onClose={onCloseCanvas} isVisible={isVisible} isFocused={() => isVisible && onIsCanvasFocused(tab.id)} onFocusPrompt={onCanvasFocusPrompt} onCompose={onCompose} onOpenCanvas={onOpenCanvas} preview={editorPreview} />
        </LazySurfaceBoundary>
      );
    }
    return (
      <LazySurfaceBoundary resetKeys={[tab.id, tab.projectId, tab.surface]} title="Canvas ran into a problem" fallback={<PaneLoadingFallback label="Loading canvas" visuallyHidden />}>
        <LazyCanvasView key={tab.id} tab={tab} bottomInset={bottomInset} onActivate={onActivateCanvas} onClose={onCloseCanvas} isVisible={isVisible} isFocused={() => isVisible && onIsCanvasFocused(tab.id)} onFocusPrompt={onCanvasFocusPrompt} onCompose={onCompose} onOpenCanvas={onOpenCanvas} onOpenWindow={onPopOutCanvas ? () => onPopOutCanvas(tab.id) : undefined} />
      </LazySurfaceBoundary>
    );
  }
  if (tab.kind === 'computer') return <ComputerView key={tab.id} tab={tab} />;
  if (tab.kind === 'preview') {
    return (
      <LazySurfaceBoundary resetKeys={[tab.id]} title="Preview ran into a problem" fallback={<PaneLoadingFallback label="Loading preview" />}>
        <LazyPreviewTab key={tab.id} tab={tab} isVisible={isVisible} />
      </LazySurfaceBoundary>
    );
  }
  if (tab.kind === 'artifact') {
    return (
      <ArtifactView
        key={tab.id}
        tab={tab}
        onOpenArtifact={onOpenArtifact}
        onCompose={onCompose}
        onRenameArtifact={onRenameArtifact}
        onSaveDraft={onSaveArtifactDraft}
        onDuplicate={onDuplicateArtifact}
        onSelectVersion={onSelectArtifactVersion}
        onRestoreVersion={onRestoreArtifactVersion}
        onOpenLink={onOpenBrowserUrl ?? workspaceFileLinks?.openBrowserUrl}
      />
    );
  }
  if (!onDiffModeChange || !onDiffChange || !onDiffSave) return <ResourceUnsupported />;
  return (
    <LazySurfaceBoundary resetKeys={[tab.id]} fallback={<PaneLoadingFallback label="Loading diff" />}>
      <LazyDiffView tab={tab} bottomInset={bottomInset} onModeChange={(mode) => onDiffModeChange(tab, mode)} onChange={(content) => onDiffChange(tab, content)} onSave={(content) => onDiffSave(content === undefined ? tab : { ...tab, content })} />
    </LazySurfaceBoundary>
  );
}
