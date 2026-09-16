import { useRef, useState } from 'react';
import type { Monaco } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';

import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import type { DiffWorkspaceTab, ReviewFindingContext } from '../../../../entities/workspace-tab/model/types.js';
import { DiffEditorSurface } from './DiffEditorSurface.js';
import { DiffToolbar } from './DiffToolbar.js';
import { useDiffEditorLifecycle } from '../hooks/useDiffEditorLifecycle.js';
import { useReviewFindingViewZone } from '../hooks/useReviewFindingViewZone.js';
import { diffBreadcrumb, diffModelUris } from '../model/diff-contracts.js';

export interface DiffViewProps {
  tab: DiffWorkspaceTab;
  /** Measured docked-composer clearance in px. */
  bottomInset: number;
  onModeChange: (mode: 'diff' | 'edit') => void;
  onChange: (content: string) => void;
  onSave: () => Promise<void>;
  onFixReviewFinding: (finding: ReviewFindingContext) => void;
  /** Compatibility bridge while the Review annotation remains in its legacy owner. */
  renderReviewFinding: (finding: ReviewFindingContext, onFix: (finding: ReviewFindingContext) => void) => React.JSX.Element;
}

/** Canonical Workspace surface for a saved or review-scoped diff tab. */
export function DiffView({ tab, bottomInset, onModeChange, onChange, onSave, onFixReviewFinding, renderReviewFinding }: DiffViewProps): React.JSX.Element {
  const [split, setSplit] = useState(false);
  const [monaco, setMonaco] = useState<Monaco | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const diffEditorRef = useRef<MonacoEditor.IStandaloneDiffEditor | null>(null);
  const modelUris = diffModelUris(tab.worktreePath, tab.relPath);
  const breadcrumb = diffBreadcrumb(tab.relPath);
  const finding = tab.reviewFinding;
  const { mountDiffEditor, mountEditor } = useDiffEditorLifecycle({
    monaco, onSave, setMonaco, setSaveError, title: tab.title, diffEditorRef,
  });
  useReviewFindingViewZone({
    content: tab.content, diffEditorRef, finding, monaco, onFixReviewFinding, renderFinding: renderReviewFinding,
  });

  if (tab.error) return <div className="grid h-full place-items-center text-danger" role="alert">{tab.error}</div>;
  if (tab.original === null || tab.content === null) {
    return <div className="grid h-full place-items-center text-muted-foreground"><LoadingIndicator size="sm" label="Loading diff" visuallyHidden /></div>;
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {!finding && <DiffToolbar breadcrumb={breadcrumb} content={tab.content} mode={tab.mode} onModeChange={onModeChange} split={split} onSplitChange={setSplit} />}
      {saveError && <div className="border-b border-danger/30 px-3 py-1 text-[11px] text-danger" role="alert">{saveError}</div>}
      <DiffEditorSurface bottomInset={bottomInset} finding={finding} modelUris={modelUris} mountDiffEditor={mountDiffEditor} mountEditor={mountEditor} onChange={onChange} split={split} tab={tab} />
    </div>
  );
}
