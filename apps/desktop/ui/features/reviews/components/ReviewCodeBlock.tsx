import { useEffect, useState } from 'react';
import Editor, { type Monaco, type OnMount } from '@monaco-editor/react';
import { defineReviewMonacoTheme, REVIEW_MONACO_THEME } from './review-monaco-theme.js';
import './review-monaco-workers.js';

function editorLanguage(language: string | null): string { const normalized = language?.trim().toLowerCase() ?? ''; return /^[a-z0-9_+-]{1,32}$/.test(normalized) ? normalized : 'plaintext'; }
function languageLabel(language: string): string { const names: Record<string, string> = { javascript: 'JavaScript', js: 'JavaScript', jsx: 'JavaScript', typescript: 'TypeScript', ts: 'TypeScript', tsx: 'TypeScript', json: 'JSON', yaml: 'YAML', yml: 'YAML' }; return names[language] ?? (language === 'plaintext' ? 'Code' : language.replace(/(^|[-_])([a-z])/g, (_match, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`)); }
const CODE_LINE_HEIGHT = 20;
const CODE_VERTICAL_PADDING = 20;
function editorHeight(code: string): number { return Math.min(Math.max(code.split('\n').length, 3), 8) * CODE_LINE_HEIGHT + CODE_VERTICAL_PADDING; }

/** A small, locally bundled, read-only source excerpt from a reviewer. */
export function ReviewCodeBlock({ label, language, code }: { label: 'Evidence' | 'Suggestion'; language: string | null; code: string }): React.JSX.Element {
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const editorLanguageName = editorLanguage(language);
  const sectionLabel = label === 'Suggestion' ? 'Suggested change' : label;
  useEffect(() => { if (!monaco) return; const refresh = (): void => { defineReviewMonacoTheme(monaco); monaco.editor.setTheme(REVIEW_MONACO_THEME); }; refresh(); const observer = new MutationObserver(refresh); observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); return () => observer.disconnect(); }, [monaco]);
  const mount: OnMount = (_editor, instance): void => { setMonaco(instance); defineReviewMonacoTheme(instance); };
  return <section aria-label={`${sectionLabel} code`} className="mt-2 min-w-0 overflow-hidden rounded-sm border border-border bg-background"><div className="flex h-7 items-center justify-between border-b border-border px-2"><span className="type-caption font-medium text-foreground">{sectionLabel}</span><span className="font-mono type-caption text-muted-foreground">{languageLabel(editorLanguageName)}</span></div><div className="min-w-0" style={{ height: editorHeight(code) }}><Editor value={code} language={editorLanguageName} theme={REVIEW_MONACO_THEME} beforeMount={defineReviewMonacoTheme} onMount={mount} options={{ automaticLayout: true, readOnly: true, domReadOnly: true, fontFamily: 'var(--font-mono-family)', fontSize: 13, lineHeight: CODE_LINE_HEIGHT, lineNumbersMinChars: 2, folding: false, glyphMargin: false, lineDecorationsWidth: 4, minimap: { enabled: false }, overviewRulerLanes: 0, padding: { top: CODE_VERTICAL_PADDING / 2, bottom: CODE_VERTICAL_PADDING / 2 }, renderLineHighlight: 'none', renderValidationDecorations: 'off', scrollBeyondLastLine: false, scrollbar: { horizontal: 'auto', vertical: 'auto' }, wordWrap: 'off' }} /></div></section>;
}
