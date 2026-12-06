import { useEffect, useRef, useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { showErrorToast } from '../../../../components/toast.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react';
import type { EditWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { defineExecMonacoTheme, EXEC_MONACO_THEME } from '../monaco/theme.js';
import { surfaceBottomInset } from '../../diffs/model/composer-clearance.js';
import { monacoLanguage } from '../monaco/workers.js';

export interface CodeEditorProps {
  tab: EditWorkspaceTab;
  worktreePath: string | null;
  bottomInset: number;
  onChange: (content: string) => void;
  /** `content` is the editor's own text when the shortcut fires, which React may not have rendered yet. */
  onSave: (content?: string) => Promise<void>;
  onDiagnosticsChange: (hasErrors: boolean) => void;
}

export function CodeEditor({ tab, worktreePath, bottomInset, onChange, onSave, onDiagnosticsChange }: CodeEditorProps): React.JSX.Element {
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const diagnosticsListenerRef = useRef<{ dispose: () => void } | null>(null);
  const modelListenerRef = useRef<{ dispose: () => void } | null>(null);
  const diagnosticsChangeRef = useRef(onDiagnosticsChange);
  diagnosticsChangeRef.current = onDiagnosticsChange;
  const relativePath = tab.displayPath ?? (worktreePath && tab.path.startsWith(`${worktreePath}/`)
    ? tab.path.slice(worktreePath.length + 1)
    : tab.path);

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

  const save = async (latest?: string): Promise<void> => {
    const dirty = latest === undefined ? tab.dirty : latest !== tab.savedContent;
    if (!dirty || tab.readOnly || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(latest);
    } catch (error) {
      setSaveError(errorMessage(error, `Couldn't save ${tab.title}. Try again.`));
    } finally {
      setSaving(false);
    }
  };

  const saveRef = useRef(save);
  saveRef.current = save;
  const mount: OnMount = (editor, instance): void => {
    setMonaco(instance);
    defineExecMonacoTheme(instance);
    // The ref keeps Cmd+S pointed at the latest React content rather than the
    // value captured on the editor's first mount.
    // The editor's text, not the tab: the tab turns dirty only after the keystroke renders, 30 to 90 ms later on a slow machine.
    editor.addCommand(instance.KeyMod.CtrlCmd | instance.KeyCode.KeyS, () => void saveRef.current(editor.getValue()));

    const reportDiagnostics = (): void => {
      const model = editor.getModel();
      const hasErrors = model !== null && instance.editor
        .getModelMarkers({ resource: model.uri })
        .some((marker: { severity: number }) => marker.severity === instance.MarkerSeverity.Error);
      diagnosticsChangeRef.current(hasErrors);
    };
    diagnosticsListenerRef.current?.dispose();
    diagnosticsListenerRef.current = instance.editor.onDidChangeMarkers((resources: readonly { toString: () => string }[]) => {
      const model = editor.getModel();
      if (model && resources.some((resource: { toString: () => string }) => resource.toString() === model.uri.toString())) reportDiagnostics();
    });
    modelListenerRef.current?.dispose();
    modelListenerRef.current = editor.onDidChangeModel(reportDiagnostics);
    reportDiagnostics();
  };

  useEffect(() => () => {
    diagnosticsListenerRef.current?.dispose();
    modelListenerRef.current?.dispose();
    diagnosticsChangeRef.current(false);
  }, []);

  if (tab.error) {
    return (
      <div className="grid h-full place-items-center p-6 type-caption text-muted-foreground">
        <ErrorNotice title={tab.error} />
        <span>File unavailable.</span>
      </div>
    );
  }
  if (tab.content === null) {
    return (
      <div className="grid h-full place-items-center p-6 text-muted-foreground">
        <LoadingIndicator size="sm" label="Loading file" visuallyHidden />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[11.5px] text-muted-foreground">
        <span className="rounded-sm bg-muted px-2 py-1 font-mono text-foreground">{relativePath}</span>
        {tab.readOnly && <span>Preview limited to 2 MB</span>}
        {saving && <LoadingIndicator label="Saving file" className="ml-auto text-[11.5px]" />}
        {saveError && <ErrorNotice title={saveError} onDismiss={() => setSaveError(null)} />}
        {tab.personalSha256 && !tab.readOnly && (
          <button type="button" disabled={!tab.dirty || saving} onClick={() => void save()}
            className="rounded-sm px-2 py-1 interactive-surface hover:text-foreground disabled:opacity-50">Save</button>
        )}
        <button
          type="button"
          className={(saving ? '' : 'ml-auto ') + 'rounded-sm px-2 py-1 interactive-surface hover:text-foreground'}
          onClick={() => {
            if (!navigator.clipboard?.writeText) {
              showErrorToast("Couldn't copy path to clipboard. Try again.", 'editor:copy-path');
              return;
            }
            void navigator.clipboard.writeText(relativePath).catch(() => {
              showErrorToast("Couldn't copy path to clipboard. Try again.", 'editor:copy-path');
            });
          }}
        >
          Copy path
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          path={tab.path}
          value={tab.content}
          language={monacoLanguage(tab.language)}
          theme={EXEC_MONACO_THEME}
          beforeMount={defineExecMonacoTheme}
          onMount={mount}
          onChange={(value) => onChange(value ?? '')}
          keepCurrentModel
          options={{
            automaticLayout: true,
            readOnly: tab.readOnly,
            fontFamily: 'var(--font-mono-family)',
            fontSize: 13,
            lineHeight: 21,
            lineNumbersMinChars: 3,
            minimap: { enabled: false },
            // The workspace shell measures the docked composer. Padding the
            // scrollable content - rather than shrinking the pane - lets the
            // final source line scroll clear of the composer, and follows it
            // smoothly as it expands. See composer-clearance.ts.
            padding: { top: 14, bottom: surfaceBottomInset(bottomInset) },
            renderLineHighlight: 'all',
            scrollBeyondLastLine: false,
            smoothScrolling: true,
            tabSize: 2,
            wordWrap: 'on',
            wrappingStrategy: 'advanced',
            scrollbar: { horizontal: 'hidden' },
          }}
        />
      </div>
    </div>
  );
}
