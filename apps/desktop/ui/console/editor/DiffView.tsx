import { Fragment, useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Spinner } from '@astryxdesign/core/Spinner';
import Editor, { DiffEditor, type Monaco, type OnMount } from '@monaco-editor/react';
import { ChevronRightGlyph } from '../../shared/icons.js';
import type { DiffWorkspaceTab } from '../workspace-tabs.js';
import { diffBreadcrumb, diffModelUris } from '../diff-contracts.js';
import { defineExecMonacoTheme, EXEC_MONACO_THEME } from './monacoTheme.js';
import './monacoWorkers.js';

interface DiffViewProps {
  tab: DiffWorkspaceTab;
  onModeChange: (mode: 'diff' | 'edit') => void;
  onChange: (content: string) => void;
  onSave: () => Promise<void>;
}

export function DiffView({ tab, onModeChange, onChange, onSave }: DiffViewProps): React.JSX.Element {
  const [split, setSplit] = useState(false);
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveRef = useRef(onSave);
  const modelUris = diffModelUris(tab.worktreePath, tab.relPath);
  const breadcrumb = diffBreadcrumb(tab.relPath);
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

  const mount: OnMount = (editor, instance): void => {
    setMonaco(instance);
    defineExecMonacoTheme(instance);
    editor.addCommand(instance.KeyMod.CtrlCmd | instance.KeyCode.KeyS, () => {
      setSaveError(null);
      void saveRef.current().catch((error: unknown) =>
        setSaveError(error instanceof Error ? error.message : `Could not save ${tab.title}.`),
      );
    });
  };

  if (tab.error) return <div className="grid h-full place-items-center text-danger" role="alert">{tab.error}</div>;
  if (tab.original === null || tab.content === null) {
    return (
      <div className="grid h-full place-items-center text-muted-foreground">
        <Spinner size="sm" shade="subtle" aria-label="Loading diff" />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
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
        <div className="flex overflow-hidden rounded-card border border-border">
          <button type="button" className={'px-2 py-1 ' + (tab.mode === 'diff' ? 'bg-accent text-foreground' : '')} onClick={() => onModeChange('diff')}>Diff</button>
          <button type="button" className={'px-2 py-1 ' + (tab.mode === 'edit' ? 'bg-accent text-foreground' : '')} onClick={() => onModeChange('edit')}>Edit</button>
        </div>
      </div>
      {saveError && <div className="border-b border-danger/30 px-3 py-1 text-[11px] text-danger" role="alert">{saveError}</div>}
      <div className="min-h-0 flex-1">
        {tab.mode === 'diff' ? (
          <DiffEditor
            original={tab.original}
            modified={tab.content}
            originalModelPath={modelUris.original}
            modifiedModelPath={modelUris.modified}
            language={tab.language}
            theme={EXEC_MONACO_THEME}
            beforeMount={defineExecMonacoTheme}
            onMount={(_editor, instance) => setMonaco(instance)}
            options={{
              automaticLayout: true,
              readOnly: true,
              renderSideBySide: split,
              renderIndicators: true,
              renderMarginRevertIcon: false,
              diffWordWrap: 'off',
              hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 4, revealLineCount: 10 },
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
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
              padding: { top: 14, bottom: 14 },
            }}
          />
        )}
      </div>
    </div>
  );
}
