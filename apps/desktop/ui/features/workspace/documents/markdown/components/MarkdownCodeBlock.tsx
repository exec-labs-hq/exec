import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { LazySurfaceBoundary, lazyWithRetry } from '../../../../../components/LazySurface.js';
import { showErrorToast } from '../../../../../components/toast.js';
import { monacoLanguage } from '../../monaco/typescript-defaults.js';

const LINE_HEIGHT_PX = 21;
const VERTICAL_PADDING_PX = 24;
const MIN_EDITOR_HEIGHT_PX = 45;
const MAX_EDITOR_HEIGHT_PX = 420;

function isRealBrowserDom(): boolean {
  return (
    typeof window !== 'undefined' &&
    !('happyDOM' in window) &&
    !navigator.userAgent.includes('jsdom')
  );
}

const LazyMarkdownMonacoSnippet = lazyWithRetry(async () => {
  if (isRealBrowserDom()) {
    await import('../../monaco/workers.js');
  }
  return import('./MarkdownMonacoSnippet.js');
});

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
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const code = source.endsWith('\n') ? source.slice(0, -1) : source;
  const lineCount = Math.max(1, code.split('\n').length);
  const initialHeight = Math.min(
    MAX_EDITOR_HEIGHT_PX,
    Math.max(MIN_EDITOR_HEIGHT_PX, lineCount * LINE_HEIGHT_PX + VERTICAL_PADDING_PX),
  );
  const [editorHeight, setEditorHeight] = useState(initialHeight);
  const { monacoId: language, label, extension } = resolveCodeBlockLanguage(info);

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
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (inView || !mounted || typeof IntersectionObserver === 'undefined') return;
    const node = sectionRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: '400px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [inView, mounted]);

  const handleContentHeightChange = useCallback((contentHeight: number): void => {
    setEditorHeight(Math.min(MAX_EDITOR_HEIGHT_PX, Math.max(MIN_EDITOR_HEIGHT_PX, Math.ceil(contentHeight))));
  }, []);

  if (!mounted) {
    return <pre><code>{source}</code></pre>;
  }

  const copyCode = async (): Promise<void> => {
    if (!navigator.clipboard?.writeText) {
      showErrorToast("Couldn't copy code to clipboard. Try again.", 'markdown:copy-code');
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      showErrorToast("Couldn't copy code to clipboard. Try again.", 'markdown:copy-code');
    }
  };

  const plainCodeView = <pre className="exec-doc-codeblock-pre"><code>{source}</code></pre>;

  return (
    <section
      ref={sectionRef}
      className="exec-doc-codeblock"
      data-language={language}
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
        {inView && isRealBrowserDom() ? (
          <LazySurfaceBoundary inline resetKeys={[language, code]} fallback={plainCodeView}>
            <LazyMarkdownMonacoSnippet
              modelPath={`inmemory://markdown-preview/${instanceId}.${extension}`}
              language={language}
              code={code}
              lineCount={lineCount}
              fallback={plainCodeView}
              onContentHeightChange={handleContentHeightChange}
            />
          </LazySurfaceBoundary>
        ) : (
          plainCodeView
        )}
      </div>
    </section>
  );
}
