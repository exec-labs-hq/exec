import { useEffect, useRef, useState } from 'react';
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react';
import type { EditWorkspaceTab } from '../workspace-tabs.js';
import { defineVoxMonacoTheme, VOX_MONACO_THEME } from './monacoTheme.js';
import './monacoWorkers.js';

interface CodeEditorProps {
  tab: EditWorkspaceTab;
  worktreePath: string | null;
  onChange: (content: string) => void;
  onSave: () => Promise<void>;
}

/** Scroll clearance below the last line so it can rest above the floating
 * composer panel without reserving/reflowing layout as the panel expands. */
const BOTTOM_CLEARANCE = 88;

export function CodeEditor({ tab, worktreePath, onChange, onSave }: CodeEditorProps): React.JSX.Element {
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const relativePath = worktreePath && tab.path.startsWith(`${worktreePath}/`)
    ? tab.path.slice(worktreePath.length + 1)
    : tab.path;

  useEffect(() => {
    if (!monaco) return;
    const refresh = (): void => {
      defineVoxMonacoTheme(monaco);
      monaco.editor.setTheme(VOX_MONACO_THEME);
    };
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [monaco]);

  const save = async (): Promise<void> => {
    if (!tab.dirty || tab.readOnly || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : `Could not save ${tab.title}.`);
    } finally {
      setSaving(false);
    }
  };

  const saveRef = useRef(save);
  saveRef.current = save;
  const mount: OnMount = (editor, instance): void => {
    setMonaco(instance);
    defineVoxMonacoTheme(instance);
    // The ref keeps Cmd+S pointed at the latest React content rather than the
    // value captured on the editor's first mount.
    editor.addCommand(instance.KeyMod.CtrlCmd | instance.KeyCode.KeyS, () => void saveRef.current());
  };

  if (tab.error) {
    return <div className="grid h-full place-items-center p-6 text-[13px] text-danger" role="alert">{tab.error}</div>;
  }
  if (tab.content === null) {
    return <div className="grid h-full place-items-center p-6 text-[13px] text-muted-foreground" role="status">Loading file…</div>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[11.5px] text-muted-foreground">
        <span className="rounded-md bg-muted px-2 py-1 font-mono text-foreground">{relativePath}</span>
        {tab.readOnly && <span>Preview limited to 2 MB</span>}
        {saving && <span className="ml-auto" role="status">Saving…</span>}
        {saveError && <span className="ml-auto text-danger" role="alert">{saveError}</span>}
        <button
          type="button"
          className={(saving || saveError ? '' : 'ml-auto ') + 'rounded-md px-2 py-1 hover:bg-muted hover:text-foreground'}
          onClick={() => void navigator.clipboard.writeText(relativePath)}
        >
          Copy path
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          path={tab.path}
          value={tab.content}
          language={tab.language}
          theme={VOX_MONACO_THEME}
          beforeMount={defineVoxMonacoTheme}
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
            padding: { top: 14, bottom: BOTTOM_CLEARANCE },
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
