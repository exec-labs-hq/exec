/**
 * A blank Markdown document uses the workspace direct-writing canvas.
 * The file exists in the active worktree before this canvas appears.
 *
 * The document has one writer at a time. While an agent turn owns it the canvas
 * is read-only and says so, because the bytes on screen are about to be
 * replaced by whatever the agent leaves on disk.
 */
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  LazySurfaceBoundary,
  lazyWithRetry,
  PaneLoadingFallback,
} from '../../../../components/LazySurface.js';
import type { MarkdownWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { BLOCK_LANE_WIDTH, PROSE_WIDTH, type CanvasApi } from '../canvas/public.js';
import { MarkdownPreview, type PreviewApi } from './MarkdownPreview.js';
import { MarkdownOutline } from './components/MarkdownOutline.js';
import { MarkdownWideLayoutContext } from './wideLayout.js';
import type { CanvasStructure } from '../canvas/public.js';
import { EmptyMarkdownDocument } from './components/EmptyMarkdownDocument.js';
import type { MarkdownSourceCanvasProps } from './components/MarkdownSourceCanvas.js';
import { DocumentToolbar, type DocumentMode } from '../toolbar/public.js';
import type { DocumentAgentResult } from '../agent/model/contracts.js';

/** The reading column plus the outline beside it, in a window wide enough for both. */
const WIDE_LAYOUT_WIDTH = PROSE_WIDTH + 48 + 224;

const LazyMarkdownSourceCanvas = lazyWithRetry<MarkdownSourceCanvasProps>(() =>
  import('./components/MarkdownSourceCanvas.js').then((m) => ({
    default: m.MarkdownSourceCanvas,
  })),
);

export interface MarkdownDocumentViewProps {
  tab: MarkdownWorkspaceTab;
  /** An agent turn owns this document: it is not the person's to edit. */
  agentOwned: boolean;
  result?: DocumentAgentResult;
  /** Room for the docked prompt, so the last line is never behind it. */
  bottomInset: number;
  onChange: (content: string) => void;
  onSave: (title: string) => Promise<void>;
  /** Opens a web link in Exec's built-in browser. */
  onOpenLink?: (href: string) => void;
}

export function MarkdownDocumentView({
  tab,
  agentOwned,
  result,
  bottomInset,
  onChange,
  onSave,
  onOpenLink,
}: MarkdownDocumentViewProps): React.JSX.Element {
  const dirty = tab.content !== tab.savedContent;
  // A document that has never been saved always has something for Save to do,
  // including an empty one the person means to keep. Without this the toolbar
  // offered the action and this refused it.
  const unsaved = tab.path === null || dirty;
  const canvasRef = useRef<CanvasApi | null>(null);
  const savingRef = useRef(false);
  const savingContentRef = useRef<string | null>(null);
  const pendingTitleRef = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const wide = useContext(MarkdownWideLayoutContext);
  const previewRef = useRef<PreviewApi | null>(null);
  const [structure, setStructure] = useState<CanvasStructure | null>(null);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const focusWriting = useCallback((): void => canvasRef.current?.focusEnd(), []);
  const agentOwnedRef = useRef(agentOwned);
  agentOwnedRef.current = agentOwned;
  /**
   * A document that has something to read opens as a document. A new, empty one
   * opens where it can be written, because a blank preview with no caret is a
   * dead end on the first thing a person does with this surface.
   */
  const [mode, setMode] = useState<DocumentMode>(
    () => tab.content.trim().length > 0 ? 'preview' : 'developer',
  );

  /**
   * A finished turn returns the document to Preview.
   *
   * What an agent leaves is something to read, not something to proofread as
   * source, and a person who switched to Raw to watch the markers change did
   * that for the turn rather than for good. Switching on the falling edge only,
   * so it never fights a choice made while the agent works.
   */
  const wasAgentOwned = useRef(agentOwned);
  useEffect(() => {
    if (wasAgentOwned.current && !agentOwned) setMode('preview');
    wasAgentOwned.current = agentOwned;
  }, [agentOwned]);
  const completedAt = result?.status === 'completed' || result?.status === 'unchanged' ? result.completedAt : null;
  useEffect(() => {
    if (completedAt !== null) setMode('preview');
  }, [completedAt]);
  const runSave = useCallback((title: string): void => {
    // Re-checked here, not only at `save`, because a trailing write is issued
    // after an await. A turn can take the document during that await, and this
    // is the point where an already queued save would have written over it.
    if (agentOwnedRef.current) return;
    savingRef.current = true;
    savingContentRef.current = tab.content;
    setSaving(true);
    setSaveError(null);
    void onSave(title)
      .catch(() => setSaveError("Couldn't save this Markdown file. Try again."))
      .finally(() => {
        savingRef.current = false;
        savingContentRef.current = null;
        setSaving(false);
        const pendingTitle = pendingTitleRef.current;
        pendingTitleRef.current = null;
        if (pendingTitle !== null && !agentOwnedRef.current) runSave(pendingTitle);
      });
  }, [onSave, tab.content]);

  const save = useCallback((title: string): void => {
    // The turn flushes the document itself before it starts, and adopts what the
    // agent wrote when it ends. A save from underneath would write bytes from
    // before the turn over bytes from after it.
    if (agentOwnedRef.current) return;
    if (savingRef.current) {
      pendingTitleRef.current = title;
      return;
    }
    if (!unsaved && title === tab.title) return;
    runSave(title);
  }, [runSave, tab.title, unsaved]);

  // A write snapshots the editor bytes. If a person keeps typing before it
  // settles, issue one trailing write after completion so that dirty does not
  // become a silent dead-end requiring them to press Save a second time.
  useEffect(() => {
    if (agentOwned || !savingRef.current || savingContentRef.current === tab.content) return;
    pendingTitleRef.current ??= tab.title;
  }, [agentOwned, tab.content, tab.title]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <DocumentToolbar
        canvas={canvasRef}
        file={{
          path: tab.path,
          title: tab.title,
          dirty: unsaved,
          saving,
          saveError,
          onSave: save,
        }}
        readOnly={agentOwned}
        mode={mode}
        onModeChange={setMode}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-8" style={{ paddingBottom: bottomInset }}>
        {mode === 'preview' ? (
          <div className="mx-auto flex min-h-full w-full justify-center gap-12 pt-4" style={{ maxWidth: wide ? WIDE_LAYOUT_WIDTH : PROSE_WIDTH }}>
            <div className="flex min-h-full w-full min-w-0 flex-col" style={{ maxWidth: PROSE_WIDTH }}>
              {tab.content.trim().length > 0 ? (
                <MarkdownPreview
                  content={tab.content}
                  apiRef={previewRef}
                  onStructureChange={wide ? setStructure : undefined}
                  onActiveHeadingChange={wide ? setActiveHeading : undefined}
                  onOpenLink={onOpenLink}
                  onChange={agentOwned ? undefined : onChange}
                />
              ) : (
                <EmptyMarkdownDocument onEdit={() => setMode('developer')} />
              )}
            </div>
            {wide && structure && (
              // Beside the column, not over it: hidden where there is no room for both.
              <aside className="sticky top-4 hidden max-h-[calc(100vh-7rem)] w-56 shrink-0 self-start overflow-y-auto min-[1000px]:block">
                <MarkdownOutline
                  headings={structure.headings}
                  activeAddress={activeHeading}
                  onSelect={(address) => previewRef.current?.scrollToHeading(address)}
                />
              </aside>
            )}
          </div>
        ) : (
          <div className="mx-auto flex min-h-full w-full flex-col pt-4" style={{ maxWidth: BLOCK_LANE_WIDTH }}>
            <LazySurfaceBoundary
              resetKeys={[tab.id]}
              fallback={<PaneLoadingFallback label="Loading editor" />}
            >
              <LazyMarkdownSourceCanvas
                value={tab.content}
                onChange={onChange}
                display="source"
                readOnly={agentOwned}
                placeholder="Start writing in Markdown…"
                apiRef={canvasRef}
                protectChecklist={false}
                onSaveRequest={() => save(tab.title)}
              />
            </LazySurfaceBoundary>
            <div
              aria-hidden="true"
              className={'min-h-24 flex-1 ' + (agentOwned ? '' : 'cursor-text')}
              onMouseDown={agentOwned ? undefined : focusWriting}
            />
          </div>
        )}
      </div>
    </div>
  );
}
