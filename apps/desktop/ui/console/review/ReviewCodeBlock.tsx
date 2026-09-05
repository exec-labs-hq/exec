import { useEffect, useState } from 'react';
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react';
import { defineExecMonacoTheme, EXEC_MONACO_THEME } from '../editor/monacoTheme.js';
import '../editor/monacoWorkers.js';

function editorLanguage(language: string | null): string {
  const normalized = language?.trim().toLowerCase() ?? '';
  return /^[a-z0-9_+-]{1,32}$/.test(normalized) ? normalized : 'plaintext';
}

function languageLabel(language: string): string {
  const names: Record<string, string> = {
    javascript: 'JavaScript',
    js: 'JavaScript',
    jsx: 'JavaScript',
    typescript: 'TypeScript',
    ts: 'TypeScript',
    tsx: 'TypeScript',
    json: 'JSON',
    yaml: 'YAML',
    yml: 'YAML',
  };
  if (names[language]) return names[language];
  if (language === 'plaintext') return 'Code';
  return language.replace(/(^|[-_])([a-z])/g, (_match, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`);
}

const CODE_LINE_HEIGHT = 20;
const CODE_VERTICAL_PADDING = 20;

function editorHeight(code: string): number {
  // The reviewer prompt bounds code to eight lines. Clamp nevertheless so a
  // malformed body stays visually bounded and a three-line proof has no empty
  // scroll area beneath it.
  const lineCount = code.split('\n').length;
  return Math.min(Math.max(lineCount, 3), 8) * CODE_LINE_HEIGHT + CODE_VERTICAL_PADDING;
}

/**
 * A small source or patch excerpt from a reviewer.
 *
 * The renderer accepts this only after the body parser recognizes an explicit
 * labelled fence. Monaco is read-only, bundled locally, and receives code as
 * a value rather than as HTML, so untrusted review output cannot act.
 */
export function ReviewCodeBlock({
  label,
  language,
  code,
}: {
  label: 'Evidence' | 'Suggestion';
  language: string | null;
  code: string;
}): React.JSX.Element {
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const editorLanguageName = editorLanguage(language);
  const sectionLabel = label === 'Suggestion' ? 'Suggested change' : label;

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

  const mount: OnMount = (_editor, instance): void => {
    setMonaco(instance);
    defineExecMonacoTheme(instance);
  };

  return (
    <section aria-label={`${sectionLabel} code`} className="mt-2 min-w-0 overflow-hidden rounded-sm border border-border bg-background">
      <div className="flex h-7 items-center justify-between border-b border-border px-2">
        <span className="type-caption font-medium text-foreground">{sectionLabel}</span>
        <span className="font-mono type-caption text-muted-foreground">{languageLabel(editorLanguageName)}</span>
      </div>
      <div className="min-w-0" style={{ height: editorHeight(code) }}>
        <Editor
          value={code}
          language={editorLanguageName}
          theme={EXEC_MONACO_THEME}
          beforeMount={defineExecMonacoTheme}
          onMount={mount}
          options={{
            automaticLayout: true,
            readOnly: true,
            domReadOnly: true,
            fontFamily: 'var(--font-mono-family)',
            fontSize: 13,
            lineHeight: CODE_LINE_HEIGHT,
            lineNumbersMinChars: 2,
            folding: false,
            glyphMargin: false,
            lineDecorationsWidth: 4,
            minimap: { enabled: false },
            overviewRulerLanes: 0,
            padding: { top: CODE_VERTICAL_PADDING / 2, bottom: CODE_VERTICAL_PADDING / 2 },
            renderLineHighlight: 'none',
            renderValidationDecorations: 'off',
            scrollBeyondLastLine: false,
            scrollbar: { horizontal: 'auto', vertical: 'auto' },
            wordWrap: 'off',
          }}
        />
      </div>
    </section>
  );
}
