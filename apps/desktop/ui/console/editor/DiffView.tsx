import { Fragment, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Icon } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../../shared/LoadingIndicator.js';
import { errorMessage } from '../../shared/operations.js';
import Editor, { DiffEditor, type Monaco, type OnMount } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';
import { ChevronRightGlyph } from '../../shared/icons.js';
import { ReviewFindingAnnotation } from '../review/ReviewFindingDetail.js';
import type { DiffWorkspaceTab, ReviewFindingContext } from '../workspace-tabs.js';
import { diffBreadcrumb, diffModelUris } from '../diff-contracts.js';
import { defineExecMonacoTheme, EXEC_MONACO_THEME } from './monacoTheme.js';
import { surfaceBottomInset } from './composer-clearance.js';
import './monacoWorkers.js';

interface DiffViewProps {
  tab: DiffWorkspaceTab;
  /** Measured docked-composer clearance in px. See composer-clearance.ts. */
  bottomInset: number;
  onModeChange: (mode: 'diff' | 'edit') => void;
  onChange: (content: string) => void;
  onSave: () => Promise<void>;
  onFixReviewFinding: (finding: ReviewFindingContext) => void;
}

export function DiffView({
  tab,
  bottomInset,
  onModeChange,
  onChange,
  onSave,
  onFixReviewFinding,
}: DiffViewProps): React.JSX.Element {
  const [split, setSplit] = useState(false);
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveRef = useRef(onSave);
  const diffEditorRef = useRef<MonacoEditor.IStandaloneDiffEditor | null>(null);
  const modelUris = diffModelUris(tab.worktreePath, tab.relPath);
  const breadcrumb = diffBreadcrumb(tab.relPath);
  const finding = tab.reviewFinding;
  const hasFindingFile = finding !== null && tab.content !== null;
  saveRef.current = onSave;

  useEffect(() => {
    if (!monaco) return;
    const refresh = (): void => {
      defineExecMonacoTheme(monaco);
      monaco.editor.setTheme(EXEC_MONACO_THEME);
    };
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [monaco]);

  // A view zone reserves space after the file's last line. It is a neutral
  // file footer, not a source-line claim, so current and earlier reviewed
  // trees share the same compact presentation. Its height follows the wrapped
  // annotation content, otherwise a short initial reservation clips the action.
  useEffect(() => {
    if (!hasFindingFile || !finding) return;
    const editor = diffEditorRef.current?.getModifiedEditor();
    const model = editor?.getModel();
    if (!editor || !model) return;

    const node = document.createElement('div');
    // The card owns its own border and padding, so the zone only has to give
    // it room to sit clear of the last line and the editor's edges.
    node.className = 'w-full min-w-0 px-3 pb-3 pt-2';
    // Monaco paints `.view-lines` after `.view-zones` inside the same stacking
    // context, so an untouched zone is covered by the text layer and its one
    // action never receives a press. Lifting the zone is what makes the card
    // clickable rather than decorative.
    node.style.zIndex = '10';
    const root = createRoot(node);
    const viewZone: MonacoEditor.IViewZone = {
      afterLineNumber: model.getLineCount(),
      heightInPx: 1,
      domNode: node,
      suppressMouseDown: false,
    };
    let zoneId: string | null = null;
    editor.changeViewZones((accessor) => {
      zoneId = accessor.addZone(viewZone);
    });
    const layoutViewZone = (): void => {
      node.style.width = `${editor.getLayoutInfo().contentWidth}px`;
      const height = node.scrollHeight;
      if (height === 0 || height === viewZone.heightInPx || zoneId === null) return;
      viewZone.heightInPx = Math.ceil(node.scrollHeight);
      const id = zoneId;
      editor.changeViewZones((accessor) => accessor.layoutZone(id));
    };
    // This root is owned by Monaco rather than the React tree. Force its first
    // commit before measuring so every body part and the action are included.
    flushSync(() => root.render(<ReviewFindingAnnotation finding={finding} onFix={onFixReviewFinding} />));
    const resizeObserver = new ResizeObserver(() => layoutViewZone());
    resizeObserver.observe(node);
    const layoutSubscription = editor.onDidLayoutChange(layoutViewZone);
    editor.revealLineInCenter(model.getLineCount());
    const layoutFrame = window.requestAnimationFrame(layoutViewZone);
    const focusFrame = window.requestAnimationFrame(() => {
      node.querySelector<HTMLElement>('[tabindex="-1"]')?.focus();
    });

    return () => {
      resizeObserver.disconnect();
      layoutSubscription.dispose();
      window.cancelAnimationFrame(layoutFrame);
      window.cancelAnimationFrame(focusFrame);
      root.unmount();
      if (zoneId !== null) {
        const id = zoneId;
        editor.changeViewZones((accessor) => accessor.removeZone(id));
      }
    };
  }, [finding, hasFindingFile, monaco, onFixReviewFinding, tab.content]);

  const mount: OnMount = (editor, instance): void => {
    setMonaco(instance);
    defineExecMonacoTheme(instance);
    editor.addCommand(instance.KeyMod.CtrlCmd | instance.KeyCode.KeyS, () => {
      setSaveError(null);
      void saveRef.current().catch((error: unknown) =>
        setSaveError(errorMessage(error, `Couldn't save ${tab.title}. Try again.`)),
      );
    });
  };

  if (tab.error) return <div className="grid h-full place-items-center text-danger" role="alert">{tab.error}</div>;
  if (tab.original === null || tab.content === null) {
    return (
      <div className="grid h-full place-items-center text-muted-foreground">
        <LoadingIndicator size="sm" label="Loading diff" visuallyHidden />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {!finding && (
      <div className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border px-3 text-[11.5px] text-muted-foreground">
        <nav aria-label="File path" className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-[12px]">
          {breadcrumb.directories.map((directory, index) => (
            <Fragment key={`${directory}:${index}`}>
              <span className="shrink-0 text-muted-foreground">{directory}</span>
              <span aria-hidden="true" className="shrink-0 text-icon-secondary">
                <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
              </span>
            </Fragment>
          ))}
          {breadcrumb.fileType && (
            <span aria-hidden="true" className="shrink-0 rounded-sm bg-primary px-1 py-0.5 text-[9px] font-semibold leading-none text-primary-foreground">
              {breadcrumb.fileType}
            </span>
          )}
          <span className="min-w-0 truncate font-medium text-foreground">{breadcrumb.fileName}</span>
        </nav>
        <button type="button" className="rounded-sm px-2 py-1 hover:bg-muted" onClick={() => setSplit(false)} aria-pressed={!split}>Inline</button>
        <button type="button" className="rounded-sm px-2 py-1 hover:bg-muted" onClick={() => setSplit(true)} aria-pressed={split}>Split</button>
        <button type="button" className="rounded-sm px-2 py-1 hover:bg-muted" onClick={() => void navigator.clipboard.writeText(tab.content ?? '')}>Copy</button>
        {!finding && (
          <div className="flex overflow-hidden rounded-card border border-border">
            <button type="button" className={'px-2 py-1 ' + (tab.mode === 'diff' ? 'bg-accent text-foreground' : '')} onClick={() => onModeChange('diff')}>Diff</button>
            <button type="button" className={'px-2 py-1 ' + (tab.mode === 'edit' ? 'bg-accent text-foreground' : '')} onClick={() => onModeChange('edit')}>Edit</button>
          </div>
        )}
      </div>
      )}
      {saveError && <div className="border-b border-danger/30 px-3 py-1 text-[11px] text-danger" role="alert">{saveError}</div>}
      <div className="min-h-0 flex-1">
        {finding || tab.mode === 'diff' ? (
          <DiffEditor
            original={tab.original}
            modified={tab.content}
            originalModelPath={modelUris.original}
            modifiedModelPath={modelUris.modified}
            language={tab.language}
            theme={EXEC_MONACO_THEME}
            beforeMount={defineExecMonacoTheme}
            onMount={(editor, instance) => {
              diffEditorRef.current = editor;
              setMonaco(instance);
            }}
            options={{
              automaticLayout: true,
              readOnly: true,
              renderSideBySide: split,
              renderIndicators: true,
              renderMarginRevertIcon: false,
              wordWrap: finding ? 'on' : 'off',
              diffWordWrap: finding ? 'on' : 'off',
              scrollbar: finding ? { horizontal: 'hidden' } : undefined,
              hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 4, revealLineCount: 10 },
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              padding: { top: 14, bottom: surfaceBottomInset(bottomInset) },
              fontFamily: 'var(--font-mono-family)',
              fontSize: 13,
              lineHeight: 21,
            }}
          />
        ) : (
          <Editor
            path={tab.path}
            value={tab.content}
            language={tab.language}
            theme={EXEC_MONACO_THEME}
            beforeMount={defineExecMonacoTheme}
            onMount={mount}
            onChange={(value) => onChange(value ?? '')}
            keepCurrentModel
            options={{
              automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false,
              fontFamily: 'var(--font-mono-family)', fontSize: 13, lineHeight: 21,
              smoothScrolling: true,
              padding: { top: 14, bottom: surfaceBottomInset(bottomInset) },
            }}
          />
        )}
      </div>
    </div>
  );
}
