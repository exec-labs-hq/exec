import { useEffect, useState } from 'react';
import Editor, { type Monaco } from '@monaco-editor/react';
import { defineExecMonacoTheme, EXEC_MONACO_THEME } from '../monaco/theme.js';
import '../monaco/workers.js';

export interface ReadOnlyCodeViewProps {
  /** Unique model path. Its extension selects the language, as in the workspace editor. */
  path: string;
  value: string;
}

/** The workspace code editor's look and behavior without a tab: read-only, themed, syntax highlighted. */
export function ReadOnlyCodeView({ path, value }: ReadOnlyCodeViewProps): React.JSX.Element {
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
      path={path}
      value={value}
      theme={EXEC_MONACO_THEME}
      beforeMount={defineExecMonacoTheme}
      onMount={(_, instance) => setMonaco(instance)}
      options={{
        automaticLayout: true,
        readOnly: true,
        domReadOnly: true,
        fontFamily: 'var(--font-mono-family)',
        fontSize: 13,
        lineHeight: 21,
        lineNumbersMinChars: 3,
        minimap: { enabled: false },
        padding: { top: 14, bottom: 14 },
        renderLineHighlight: 'none',
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        tabSize: 2,
        wordWrap: 'on',
        wrappingStrategy: 'advanced',
        scrollbar: { horizontal: 'hidden' },
      }}
    />
  );
}
