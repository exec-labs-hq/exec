import Editor, { DiffEditor, type DiffOnMount, type OnMount } from '@monaco-editor/react';

import type { DiffWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { defineExecMonacoTheme, EXEC_MONACO_THEME } from '../../documents/monaco/theme.js';
import { surfaceBottomInset } from '../model/composer-clearance.js';
import { monacoLanguage } from '../../documents/monaco/workers.js';

interface DiffEditorSurfaceProps {
  bottomInset: number;
  modelUris: { original: string; modified: string };
  mountDiffEditor: DiffOnMount;
  mountEditor: OnMount;
  onChange: (content: string) => void;
  split: boolean;
  tab: DiffWorkspaceTab;
}

/** Monaco's editable and comparison surfaces, sharing one file identity. */
export function DiffEditorSurface({ bottomInset, modelUris, mountDiffEditor, mountEditor, onChange, split, tab }: DiffEditorSurfaceProps): React.JSX.Element {
  return (
    <div className="min-h-0 flex-1">
      {tab.mode === 'diff' ? (
        <DiffEditor
          original={tab.original!}
          modified={tab.content!}
          originalModelPath={modelUris.original}
          modifiedModelPath={modelUris.modified}
          language={monacoLanguage(tab.language)}
          theme={EXEC_MONACO_THEME}
          beforeMount={defineExecMonacoTheme}
          onMount={mountDiffEditor}
          options={{
            automaticLayout: true,
            readOnly: true,
            renderSideBySide: split,
            renderIndicators: true,
            renderMarginRevertIcon: false,
            wordWrap: 'off',
            diffWordWrap: 'off',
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
          value={tab.content!}
          language={monacoLanguage(tab.language)}
          theme={EXEC_MONACO_THEME}
          beforeMount={defineExecMonacoTheme}
          onMount={mountEditor}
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
  );
}
