import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Palette } from 'lucide-react';
import type { Editor } from '@exec-studio/core/editor';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { SavedGlyph, SaveGlyph, VideoEditorGlyph } from '../../../../components/icons/index.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { styleScope } from '../../model/style-scope.js';
import { StyleDialog } from '../../components/style/StyleDialog.js';
import { CanvasNameHint } from '../../components/chrome/CanvasNameHint.js';
import { ChromeButton } from '../../components/chrome/ChromeButton.js';
import { usePendingCanvasTitles } from '../../runtime/usePendingCanvasTitles.js';
import { useRenameDraft } from '../../runtime/useRenameDraft.js';
import { useStudioWorkspace } from '../../runtime/workspace-context.js';
import { flushPendingInspectorEdits } from '../../timeline/video-dock-public.js';
import { RenameBusyError } from '../../runtime/workspace-titles.js';
const SAVE_FAILED = 'This video could not be saved. Try again.';
const RENAME_FAILED = 'This video could not be renamed. Try again.';

/**
 * The editor's one header row: the video's name, renamed in place, and whether it is saved. A new video
 * lives in drafts until it is saved; a save that needs a name asks for it right here, as the canvas does.
 * `children` is the row's trailing controls.
 */
export function EditorTitleBar({ tab, canEdit, editable, editor, children }: {
  tab: CanvasWorkspaceTab;
  canEdit?: () => boolean;
  editable?: boolean;
  editor: Editor | null;
  children?: ReactNode;
}) {
  const owner = useStudioWorkspace();
  const pendingTitle = usePendingCanvasTitles().get(tab.id)?.title;
  const [error, setError] = useState<string | null>(null);
  const [styleOpen, setStyleOpen] = useState(false);
  const style = styleScope(tab);
  const checkCanEdit = canEdit ?? (() => !tab.readOnly);
  const canEditNow = (editable ?? checkCanEdit()) && !tab.readOnly;
  const rename = useRenameDraft((_id, value) => {
    const title = value.trim();
    if (!title || title === tab.title || !checkCanEdit()) return;
    setError(null);
    owner.renameTab(tab.id, title).catch((error: unknown) => setError(error instanceof RenameBusyError ? error.message : RENAME_FAILED));
  });
  const request = useSyncExternalStore(owner.nameRequests.subscribe, () => owner.nameRequests.get(tab.id));
  const { begin, cancel } = rename;
  useEffect(() => {
    if (request && checkCanEdit()) begin(tab.id, tab.title);
    // Only a new request starts editing; typing or a title change must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.nonce]);
  const previousTitle = useRef(tab.title);
  useEffect(() => {
    if (previousTitle.current === tab.title) return;
    previousTitle.current = tab.title;
    owner.nameRequests.clear(tab.id);
  }, [owner, tab.id, tab.title]);
  const save = () => {
    flushPendingInspectorEdits();
    setError(null);
    void owner.publishNamed(tab.id).then((outcome) => { if (outcome === 'failed') setError(SAVE_FAILED); }, () => setError(SAVE_FAILED));
  };
  const unsaved = tab.draft === true && !tab.readOnly;
  return (
    <header data-testid="editor-title-bar" className="relative flex h-11 shrink-0 items-center gap-2 border-b border-border bg-canvas-panel px-3">
      <div aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-compact-control bg-muted text-muted-foreground">
        <Icon icon={VideoEditorGlyph} size="xsm" color="inherit" />
      </div>
      <div className="relative flex min-w-0 items-center">
        {rename.target === tab.id ? (
          <input aria-label="Video title" maxLength={256} {...rename.inputProps()}
            className={`h-7 w-48 rounded-sm bg-muted px-2 type-button text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring ${request ? 'ring-1 ring-ring' : ''}`} />
        ) : (
          <ChromeButton size="barText" tooltip="Rename" className="min-w-0 max-w-64 font-semibold"
            onClick={() => !pendingTitle && checkCanEdit() && rename.begin(tab.id, tab.title)}>
            <span className="truncate">{pendingTitle ?? tab.title}</span>
          </ChromeButton>
        )}
        {request && (
          <CanvasNameHint request={request} title={tab.title} onDismiss={() => { cancel(); owner.nameRequests.clear(tab.id); }}
            onUse={(name) => { cancel(); owner.renameTab(tab.id, name).catch((error: unknown) => setError(error instanceof RenameBusyError ? error.message : RENAME_FAILED)); }} />
        )}
      </div>
      {unsaved ? (
        <ChromeButton size="barIcon" aria-label="Save video" tooltip="Save" onClick={save}>
          <Icon icon={SaveGlyph} size="xsm" color="inherit" />
        </ChromeButton>
      ) : (
        <ChromeButton size="barIcon" aria-label={tab.readOnly ? 'Video view only' : 'Video saved'}
          tooltip={tab.readOnly ? 'View only' : 'Already saved'} disabled>
          <Icon icon={SavedGlyph} size="xsm" color="inherit" />
        </ChromeButton>
      )}
      <ChromeButton size="barIcon" aria-label="Video style" tooltip={style ? 'Style' : 'Save to set a style'}
        disabled={!style || !editor || !canEditNow}
        onClick={() => canEditNow && checkCanEdit() && setStyleOpen(true)}>
        <Palette size={14} />
      </ChromeButton>
      {styleOpen && style && editor && <StyleDialog tab={tab} editor={editor} canEdit={() => canEditNow && checkCanEdit()} onClose={() => setStyleOpen(false)} />}
      {error && <ErrorNotice title={error} onDismiss={() => setError(null)} />}
      <div className="ml-auto flex shrink-0 items-center gap-1">{children}</div>
    </header>
  );
}
