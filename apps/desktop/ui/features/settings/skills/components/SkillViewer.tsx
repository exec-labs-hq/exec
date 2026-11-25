import { useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { BackGlyph } from '../../../../components/icons/index.js';
import { LazySurfaceBoundary, lazyWithRetry, PaneLoadingFallback } from '../../../../components/LazySurface.js';
import { SettingsError, SettingsSegmented } from '../../primitives/public.js';
import {
  buildSkillTree,
  formatFileSize,
  skillFileKind,
  skillFileLanguage,
} from '../model/skill-files.js';
import type { SkillViewerTarget } from '../model/skills.js';
import { useSkillFiles } from '../runtime/useSkillFiles.js';
import { SkillMarkdown } from './SkillFileContent.js';
import { SkillFileTree } from './SkillFileTree.js';

const LazyReadOnlyCodeView = lazyWithRetry(async () => ({
  default: (await import('../../../workspace/documents/code/public.js')).ReadOnlyCodeView,
}));

interface SkillViewerProps {
  target: SkillViewerTarget;
  onBack: () => void;
}

type ViewMode = 'preview' | 'source';

const CARD = 'flex min-h-[320px] min-w-0 flex-1 overflow-hidden rounded-card border border-border bg-card';

const KIND_LABEL: Record<SkillViewerTarget['kind'], string> = {
  builtin: 'Built-in Exec skill',
  user: 'Your skill',
  discovered: 'Agent skill',
};

function Header({ target, onBack, detail }: SkillViewerProps & { detail?: string }): React.JSX.Element {
  return (
    <>
      <button type="button" onClick={onBack} className="-ml-1 inline-flex w-fit self-start items-center gap-1 rounded-sm px-1.5 py-0.5 type-hint normal-case tracking-normal text-muted-foreground outline-none transition-colors interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <Icon icon={BackGlyph} size="xsm" color="inherit" />
        Skills
      </button>
      <h1 className="mt-2 type-display text-foreground">{target.label}</h1>
      <p className="mb-5 mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">
        {[KIND_LABEL[target.kind], detail].filter(Boolean).join(' - ')}
      </p>
    </>
  );
}

/** One file's header bar and body: rendered or raw Markdown, or source for scripts. */
function FilePane({ skill, path, size, body, error }: { skill: string; path: string; size?: number; body: string | null; error: string | null }): React.JSX.Element {
  const [mode, setMode] = useState<ViewMode>('preview');
  const markdown = skillFileKind(path) === 'markdown';
  const slash = path.lastIndexOf('/');
  return (
    <section className="flex min-w-0 flex-1 flex-col" aria-label={path}>
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-border px-4">
        <div className="min-w-0 flex-1 truncate text-[12.5px]">
          {slash >= 0 && <span className="text-muted-foreground">{path.slice(0, slash + 1)}</span>}
          <span className="font-medium text-foreground">{path.slice(slash + 1)}</span>
        </div>
        <span className="shrink-0 type-hint normal-case tracking-normal text-muted-foreground">
          {[skillFileLanguage(path), size !== undefined ? formatFileSize(size) : null].filter(Boolean).join(' - ')}
        </span>
        {markdown && (
          <SettingsSegmented<ViewMode>
            value={mode}
            options={[{ value: 'preview', label: 'Preview' }, { value: 'source', label: 'Source' }]}
            onChange={setMode}
            ariaLabel="File view mode"
          />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? <><SettingsError message={error} /><p className="p-4 type-caption text-muted-foreground">Skill unavailable.</p></>
          : body === null ? <p className="p-5 type-caption text-muted-foreground">Loading…</p>
          : markdown && mode === 'preview' ? <SkillMarkdown body={body} />
          : <div className="h-full"><LazySurfaceBoundary resetKeys={[path]} fallback={<PaneLoadingFallback label="Loading file" />}><LazyReadOnlyCodeView path={`skill-viewer/${skill}/${path}`} value={body} /></LazySurfaceBoundary></div>}
      </div>
    </section>
  );
}

/** A skill authored in Exec: one document, no folder. */
function SingleDocument({ target, body, onBack }: SkillViewerProps & { body: string }): React.JSX.Element {
  return (
    <div data-settings-fill className="flex min-h-0 flex-1 flex-col">
      <Header target={target} onBack={onBack} />
      <div className={CARD}><FilePane skill={target.label} path="SKILL.md" body={body} error={null} /></div>
    </div>
  );
}

/** A skill with a folder: file explorer beside the selected file. */
function SkillFolder({ target, onBack }: SkillViewerProps & { target: Extract<SkillViewerTarget, { name: string }> }): React.JSX.Element {
  const state = useSkillFiles(target.name);
  const tree = useMemo(() => buildSkillTree(state.files ?? []), [state.files]);
  const size = state.files?.find((file) => file.path === state.selectedPath)?.size;
  const count = state.files?.length;
  return (
    <div data-settings-fill className="flex min-h-0 flex-1 flex-col">
      <Header target={target} onBack={onBack} detail={count === undefined ? undefined : `${count} ${count === 1 ? 'file' : 'files'}`} />
      {state.listError ? <><SettingsError message={state.listError} /><p className="py-4 type-caption text-muted-foreground">Skill unavailable.</p></> : (
        <div className={CARD}>
          <nav aria-label="Files" className="flex w-[232px] shrink-0 flex-col border-r border-border bg-muted/40">
            <div className="flex h-10 shrink-0 items-center px-4 type-hint normal-case tracking-normal text-muted-foreground">Files</div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {state.files === null ? <p className="px-2 type-caption text-muted-foreground">Loading…</p>
                : <SkillFileTree nodes={tree} selectedPath={state.selectedPath} onSelect={state.select} />}
            </div>
          </nav>
          <FilePane key={state.selectedPath} skill={target.name} path={state.selectedPath} size={size} body={state.body} error={state.bodyError} />
        </div>
      )}
    </div>
  );
}

/** Read-only viewer for every file in a built-in, discovered, or authored skill. */
export function SkillViewer({ target, onBack }: SkillViewerProps): React.JSX.Element {
  if (target.kind === 'user') return <SingleDocument target={target} body={target.body} onBack={onBack} />;
  if ('body' in target && typeof target.body === 'string') {
    return <SingleDocument target={target} body={target.body} onBack={onBack} />;
  }
  return <SkillFolder target={target} onBack={onBack} />;
}
