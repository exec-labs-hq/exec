import { useRef, useState } from 'react';
import type { Monaco } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';

import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { LazySurfaceBoundary, lazyWithRetry, PaneLoadingFallback } from '../../../../components/LazySurface.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import type { DiffWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { DiffToolbar } from './DiffToolbar.js';
import { useDiffEditorLifecycle } from '../hooks/useDiffEditorLifecycle.js';
import { diffBreadcrumb, diffModelUris } from '../model/diff-contracts.js';

const LazyDiffEditorSurface = lazyWithRetry(async () => ({
  default: (await import('./DiffEditorSurface.js')).DiffEditorSurface,
}));

export interface DiffViewProps {
  tab: DiffWorkspaceTab;
  /** Measured docked-composer clearance in px. */
  bottomInset: number;
  onModeChange: (mode: 'diff' | 'edit') => void;
  onChange: (content: string) => void;
  onSave: (content?: string) => Promise<void>;
}

/** Canonical Workspace surface for a saved diff tab. */
export function DiffView({ tab, bottomInset, onModeChange, onChange, onSave }: DiffViewProps): React.JSX.Element {
  const [split, setSplit] = useState(false);
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const diffEditorRef = useRef<MonacoEditor.IStandaloneDiffEditor | null>(null);
  const modelUris = diffModelUris(tab.worktreePath, tab.relPath);
  const breadcrumb = diffBreadcrumb(tab.relPath);
  const { mountDiffEditor, mountEditor } = useDiffEditorLifecycle({
    monaco, onSave, setMonaco, setSaveError, title: tab.title, diffEditorRef,
  });

  if (tab.error) {
    return (
      <div className="grid h-full place-items-center p-6 type-caption text-muted-foreground">
        <ErrorNotice title={tab.error} />
        <span>Diff unavailable.</span>
      </div>
    );
  }
  if (tab.original === null || tab.content === null) {
    return <div className="grid h-full place-items-center text-muted-foreground"><LoadingIndicator size="sm" label="Loading diff" visuallyHidden /></div>;
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <DiffToolbar breadcrumb={breadcrumb} content={tab.content} mode={tab.mode} onModeChange={onModeChange} split={split} onSplitChange={setSplit} />
      {saveError && <ErrorNotice title={saveError} onDismiss={() => setSaveError(null)} />}
      <LazySurfaceBoundary resetKeys={[tab.id, tab.mode]} fallback={<PaneLoadingFallback label="Loading diff" />}>
        <LazyDiffEditorSurface bottomInset={bottomInset} modelUris={modelUris} mountDiffEditor={mountDiffEditor} mountEditor={mountEditor} onChange={onChange} split={split} tab={tab} />
      </LazySurfaceBoundary>
    </div>
  );
}
