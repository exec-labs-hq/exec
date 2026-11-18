import { useEffect, useState, type ReactNode } from 'react';
import Editor, { type Monaco } from '@monaco-editor/react';

import { defineExecMonacoTheme, EXEC_MONACO_THEME } from '../../monaco/theme.js';

const LINE_HEIGHT_PX = 21;
const MAX_UNSCROLLED_LINES = 18;

export interface MarkdownMonacoSnippetProps {
  modelPath: string;
  language: string;
  code: string;
  lineCount: number;
  fallback: ReactNode;
  onContentHeightChange: (contentHeight: number) => void;
}

export default function MarkdownMonacoSnippet(
  { modelPath, language, code, lineCount, fallback, onContentHeightChange }: MarkdownMonacoSnippetProps,
): React.JSX.Element {
  const [monaco, setMonaco] = useState<Monaco | null>(null);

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

  return (
    <Editor
      path={modelPath}
      language={language}
      value={code}
      theme={EXEC_MONACO_THEME}
      beforeMount={defineExecMonacoTheme}
      onMount={(editor, instance) => {
        setMonaco(instance);
        defineExecMonacoTheme(instance);
        instance.editor.setTheme(EXEC_MONACO_THEME);
        editor.onDidContentSizeChange((event) => {
          if (event.contentHeightChanged && event.contentHeight > 0) onContentHeightChange(event.contentHeight);
        });
      }}
      loading={fallback}
      options={{
        automaticLayout: true,
        readOnly: true,
        domReadOnly: true,
        fontFamily: 'var(--font-mono-family)',
        fontSize: 13,
        lineHeight: LINE_HEIGHT_PX,
        lineNumbers: 'on',
        lineNumbersMinChars: 3,
        glyphMargin: false,
        folding: false,
        minimap: { enabled: false },
        padding: { top: 12, bottom: 12 },
        renderLineHighlight: 'none',
        scrollBeyondLastLine: false,
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        overviewRulerBorder: false,
        contextmenu: false,
        tabSize: 2,
        wordWrap: 'on',
        wrappingStrategy: 'advanced',
        scrollbar: {
          vertical: lineCount > MAX_UNSCROLLED_LINES ? 'auto' : 'hidden',
          horizontal: 'auto',
          alwaysConsumeMouseWheel: false,
        },
      }}
    />
  );
}
