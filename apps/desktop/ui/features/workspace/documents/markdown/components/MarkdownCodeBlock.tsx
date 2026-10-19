import { useEffect, useId, useRef, useState } from 'react';
import Editor, { type Monaco } from '@monaco-editor/react';

import { defineExecMonacoTheme, EXEC_MONACO_THEME } from '../../monaco/theme.js';
import { monacoLanguage } from '../../monaco/typescript-defaults.js';

const LINE_HEIGHT_PX = 21;
const VERTICAL_PADDING_PX = 24;
const MIN_EDITOR_HEIGHT_PX = 45;
const MAX_EDITOR_HEIGHT_PX = 420;
const MAX_UNSCROLLED_LINES = 18;

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  jsx: 'javascriptreact',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rs: 'rust',
  rb: 'ruby',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  fish: 'shell',
  console: 'shell',
  yml: 'yaml',
  md: 'markdown',
  golang: 'go',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  cs: 'csharp',
  kt: 'kotlin',
  hs: 'haskell',
  objc: 'objective-c',
  tf: 'hcl',
  dockerfile: 'dockerfile',
  plaintext: 'plaintext',
  text: 'plaintext',
  txt: 'plaintext',
};

const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  typescript: 'TypeScript',
  typescriptreact: 'TSX',
  javascript: 'JavaScript',
  javascriptreact: 'JSX',
  python: 'Python',
  rust: 'Rust',
  go: 'Go',
  java: 'Java',
  cpp: 'C++',
  c: 'C',
  csharp: 'C#',
  ruby: 'Ruby',
  shell: 'Shell',
  json: 'JSON',
  yaml: 'YAML',
  toml: 'TOML',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  sql: 'SQL',
  graphql: 'GraphQL',
  markdown: 'Markdown',
  xml: 'XML',
  swift: 'Swift',
  kotlin: 'Kotlin',
  php: 'PHP',
  dockerfile: 'Dockerfile',
  plaintext: 'Text',
};

const FILE_EXTENSIONS: Readonly<Record<string, string>> = {
  typescript: 'ts',
  javascript: 'js',
  python: 'py',
  rust: 'rs',
  go: 'go',
  java: 'java',
  cpp: 'cpp',
  c: 'c',
  csharp: 'cs',
  ruby: 'rb',
  shell: 'sh',
  json: 'json',
  yaml: 'yaml',
  html: 'html',
  css: 'css',
  sql: 'sql',
  markdown: 'md',
};

export function resolveCodeBlockLanguage(info: string): {
  monacoId: string;
  label: string;
  extension: string;
} {
  const token = info.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? '';
  if (!token) {
    return { monacoId: 'plaintext', label: 'Code', extension: 'txt' };
  }
  const normalized = LANGUAGE_ALIASES[token] ?? token;
  const monacoId = monacoLanguage(normalized);
  const label = LANGUAGE_LABELS[normalized] ?? LANGUAGE_LABELS[monacoId] ?? token.toUpperCase();
  const extension = FILE_EXTENSIONS[monacoId] ?? 'txt';
  return { monacoId, label, extension };
}

function isRealBrowserDom(): boolean {
  return typeof window !== 'undefined' && !('happyDOM' in window);
}

let workersPromise: Promise<unknown> | null = null;
function ensureMonacoWorkers(): Promise<unknown> {
  workersPromise ??= import('../../monaco/workers.js');
  return workersPromise;
}

export interface MarkdownCodeBlockProps {
  info: string;
  source: string;
}

/**
 * Renders a fenced Markdown code block using Exec's read-only Monaco code preview
 * (`EXEC_MONACO_THEME`), while preserving synchronous `<pre><code>` markup for SSR.
 */
export function MarkdownCodeBlock({ info, source }: MarkdownCodeBlockProps): React.JSX.Element {
  const instanceId = useId().replace(/[:]/g, '-');
  const sectionRef = useRef<HTMLElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [inView, setInView] = useState(() => typeof IntersectionObserver === 'undefined');
  const [workerReady, setWorkerReady] = useState(false);
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const displayCode = source.endsWith('\n') ? source.slice(0, -1) : source;
  const lineCount = Math.max(1, displayCode.split('\n').length);
  const initialHeight = Math.min(
    MAX_EDITOR_HEIGHT_PX,
    Math.max(MIN_EDITOR_HEIGHT_PX, lineCount * LINE_HEIGHT_PX + VERTICAL_PADDING_PX),
  );
  const [editorHeight, setEditorHeight] = useState(initialHeight);
  const { monacoId, label, extension } = resolveCodeBlockLanguage(info);

  useEffect(() => {
    setEditorHeight(
      Math.min(
        MAX_EDITOR_HEIGHT_PX,
        Math.max(MIN_EDITOR_HEIGHT_PX, lineCount * LINE_HEIGHT_PX + VERTICAL_PADDING_PX),
      ),
    );
  }, [lineCount]);

  useEffect(() => {
    setMounted(true);
    let active = true;
    if (isRealBrowserDom() && inView) {
      void ensureMonacoWorkers().then(() => {
        if (active) setWorkerReady(true);
      });
    }
    return () => {
      active = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, [inView]);

  useEffect(() => {
    if (inView || !mounted || typeof IntersectionObserver === 'undefined') return;
    const node = sectionRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '400px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [inView, mounted]);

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

  if (!mounted) {
    return <pre><code>{source}</code></pre>;
  }

  const copyCode = async (): Promise<void> => {
    try {
      await navigator.clipboard?.writeText(displayCode);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard unavailable in non-secure test contexts.
    }
  };

  return (
    <section
      ref={sectionRef}
      className="exec-doc-codeblock"
      data-language={monacoId}
      aria-label={`${label} code preview`}
    >
      <header className="exec-doc-codeblock-header">
        <span className="exec-doc-codeblock-lang">{label}</span>
        <button
          type="button"
          className="exec-doc-codeblock-copy interactive-surface"
          onClick={() => void copyCode()}
          aria-label="Copy code"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </header>
      <div className="exec-doc-codeblock-body" style={{ height: `${editorHeight}px` }}>
        {inView && workerReady ? (
          <Editor
            path={`inmemory://markdown-preview/${instanceId}.${extension}`}
            language={monacoId}
            value={displayCode}
            theme={EXEC_MONACO_THEME}
            beforeMount={defineExecMonacoTheme}
            onMount={(editor, instance) => {
              setMonaco(instance);
              defineExecMonacoTheme(instance);
              instance.editor.setTheme(EXEC_MONACO_THEME);
              editor.onDidContentSizeChange((event) => {
                if (event.contentHeightChanged && event.contentHeight > 0) {
                  setEditorHeight(
                    Math.min(MAX_EDITOR_HEIGHT_PX, Math.max(MIN_EDITOR_HEIGHT_PX, Math.ceil(event.contentHeight))),
                  );
                }
              });
            }}
            loading={<pre className="exec-doc-codeblock-pre"><code>{source}</code></pre>}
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
        ) : (
          <pre className="exec-doc-codeblock-pre"><code>{source}</code></pre>
        )}
      </div>
    </section>
  );
}
