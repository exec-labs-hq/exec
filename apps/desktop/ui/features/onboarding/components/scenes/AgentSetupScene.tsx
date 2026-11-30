import { Icon } from '@astryxdesign/core/Icon';
import { useId, useState } from 'react';

import { CheckGlyph, FileGlyph, FolderGlyph, RepoGlyph, ToolGlyph } from '../../../../components/icons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import { SettingsStatus, SettingsTabs } from '../../../settings/public.js';
import { UnifiedDiffView } from '../../../workspace/source-control/public.js';
import { WindowControls } from './SceneWindow.js';

const FILES = {
  article: {
    path: 'src/pages/Article.tsx',
    patch: [
      '@@ -1,6 +1,10 @@',
      ' import { ArticleBody } from "./ArticleBody";',
      '+import { readingTime } from "../lib/reading-time";',
      ' ',
      ' export function Article({ article }: Props) {',
      '   return (',
      '     <article>',
      '-      <h1>{article.title}</h1>',
      '+      <header>',
      '+        <h1>{article.title}</h1>',
      '+        <p>{readingTime(article.body)} min read</p>',
      '+      </header>',
    ].join('\n'),
  },
  helper: {
    path: 'src/lib/reading-time.ts',
    patch: [
      '@@ -0,0 +1,8 @@',
      '+const WORDS_PER_MINUTE = 220;',
      '+',
      '+export function readingTime(text: string): number {',
      '+  const words = text.trim().split(/\\s+/).filter(Boolean);',
      '+  if (words.length === 0) return 0;',
      '+',
      '+  return Math.ceil(words.length / WORDS_PER_MINUTE);',
      '+}',
    ].join('\n'),
  },
} as const;

const TABS = [
  { value: 'article', label: 'Article.tsx', icon: FileGlyph },
  { value: 'helper', label: 'reading-time.ts', icon: FileGlyph },
  { value: 'checks', label: 'Checks', icon: ToolGlyph },
] as const;
type View = (typeof TABS)[number]['value'];

const CHECK_GROUPS = [
  { label: 'Unit tests', results: ['Counts words across line breaks', 'Rounds up partial minutes', 'Handles empty articles'] },
  { label: 'Docs build', results: ['12 pages built', 'No broken links'] },
] as const;

export function AgentSetupScene(): React.JSX.Element {
  const [view, setView] = useState<View>('article');
  const id = useId();
  const file = view === 'checks' ? null : FILES[view];

  return (
    <div className="flex min-h-full flex-col px-5 py-5">
      <section aria-label="Example coding project" className="mx-auto my-auto flex w-full max-w-[688px] flex-col overflow-hidden rounded-card border border-border-strong bg-background shadow-panel">
        <header className="flex h-9 items-center gap-2 border-b border-border bg-sidebar pr-3">
          <WindowControls active />
          <span className="flex min-w-0 flex-1 items-center gap-1.5 type-button text-foreground">
            <Icon icon={FolderGlyph} size="xsm" color="inherit" />
            <span className="truncate">docs-site</span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5 type-mono text-muted-foreground">
            <Icon icon={RepoGlyph} size="xsm" color="inherit" />
            <span className="truncate">feature/reading-time</span>
          </span>
        </header>

        <div className="flex items-start gap-3 px-5 py-4">
          <div className="grid size-9 shrink-0 place-items-center rounded-sm border border-border bg-card">
            <HarnessIcon harnessId="codex" label="" size="lg" />
          </div>
          <div className="min-w-0">
            <p className="type-hint normal-case tracking-normal text-muted-foreground">Sample agent run</p>
            <h2 className="mt-0.5 type-display font-semibold tracking-tight text-foreground">Add reading time to articles</h2>
            <p className="mt-1 type-caption text-muted-foreground">The article header now estimates reading time from word count.</p>
          </div>
        </div>

        <div className="px-5">
          <SettingsTabs ariaLabel="Project changes and checks" options={TABS} value={view} onChange={setView} idPrefix={id} />
        </div>
        <div
          role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${view}`} tabIndex={0}
          className="quiet-scrollbar mx-5 mb-4 mt-3 h-64 max-h-64 min-w-0 overflow-auto rounded-card border border-border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {file ? (
            <>
              <div className="border-b border-border bg-muted/50 px-3 py-2 type-mono text-muted-foreground">{file.path}</div>
              <UnifiedDiffView key={view} patch={file.patch} scrollable={false} />
            </>
          ) : (
            <div>
              <div className="border-b border-border bg-muted/50 px-3 py-2 type-mono text-muted-foreground">$ npm test && npm run build</div>
              {CHECK_GROUPS.map(({ label, results }) => (
                <div key={label} className="px-3 py-2">
                  <h3 className="type-hint font-medium normal-case tracking-normal text-muted-foreground">{label}</h3>
                  <ul className="mt-1 divide-rows">
                    {results.map((result) => (
                      <li key={result} className="flex items-center gap-2 py-2 type-caption text-foreground">
                        <span className="text-success"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>
                        <span className="sr-only">Passed. </span><span>{result}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-sidebar px-5 py-2.5">
          <span className="mr-auto type-caption text-muted-foreground">2 files changed</span>
          <SettingsStatus label="3 tests passed" tone="success" icon={CheckGlyph} />
          <SettingsStatus label="Build passed" tone="success" icon={CheckGlyph} />
        </footer>
      </section>
    </div>
  );
}
