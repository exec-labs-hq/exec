import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import type { Timeline } from 'exec-video/model';
import { ErrorNotice } from '../../../../../components/ErrorNotice.js';
import { IconAction } from '../../../../../components/IconAction.js';
import { ExportGlyph, VideoFileGlyph, XGlyph } from '../../../../../components/icons/index.js';
import type { StudioExportState, StudioExportError, StudioExportOutput } from '../../../../../platform/tauri/studio/export.js';
import { formatExportErrorMessage, isActiveExportState, isEarlierVersionExport } from '../../model/export-options.js';
import { useExportPanel } from '../../runtime/useExportPanel.js';
import { ExportProgress } from './ExportProgress.js';
import { ExportSettings } from './ExportSettings.js';

export interface ExportPanelOverrideState {
  readonly state: StudioExportState;
  readonly pct?: number;
  readonly startedPlanHash?: string | null;
  readonly error?: StudioExportError;
  readonly output?: StudioExportOutput;
}

export interface ExportPanelProps {
  readonly projectId: string;
  readonly clientId: string;
  readonly projectTitle: string;
  readonly timeline: Timeline;
  readonly planHash: string;
  readonly agentBusy?: boolean | undefined;
  readonly embedded?: boolean | undefined;
  readonly forceEstimating?: boolean | undefined;
  readonly overrideActivity?: ExportPanelOverrideState | undefined;
  readonly onOpenViewer?: ((handle: string, fileName: string, jobId: string) => void) | undefined;
  readonly onClose: () => void;
}

function ExportFrame({ fps, embedded, isForm, onClose, children }: {
  readonly fps: number;
  readonly embedded: boolean;
  readonly isForm: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const wasForm = useRef(false);
  useEffect(() => {
    if (isForm && !wasForm.current) {
      const target = embedded ? frame.current?.closest<HTMLElement>('[role="dialog"]') : frame.current;
      target?.focus({ preventScroll: true });
    }
    wasForm.current = isForm;
  }, [embedded, isForm]);

  return (
    <div
      ref={frame}
      role={embedded ? undefined : 'dialog'}
      aria-label={embedded ? undefined : 'Export video'}
      data-testid="export-panel"
      tabIndex={-1}
      style={{ maxHeight: 'min(30rem, 62dvh)' }}
      className={`flex flex-col overflow-hidden rounded-card bg-card text-foreground outline-none ${
        embedded ? 'w-full' : 'w-80 shrink-0 border border-border shadow-floating'
      }`}
    >
      <header className="flex shrink-0 items-center gap-2.5 border-b border-border px-3.5 py-2.5">
        <div aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-compact-control bg-muted text-muted-foreground">
          <Icon icon={ExportGlyph} size="xsm" color="inherit" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="type-caption font-semibold text-foreground">Export video</h2>
          <p className="type-micro text-muted-foreground tabular-nums">MP4 - {fps} fps</p>
        </div>
        <IconAction size="compact" label="Close export" icon={XGlyph} onClick={onClose} hasTooltip={false} />
      </header>
      {children}
    </div>
  );
}

export default function ExportPanel(props: ExportPanelProps) {
  const { planHash, embedded = false, forceEstimating = false, overrideActivity, onClose } = props;
  const panel = useExportPanel(props);
  const active = overrideActivity ?? panel.activity;
  const failure = active?.state === 'failed' ? active.error ?? null : panel.submitError;
  const isRunning = Boolean(active && isActiveExportState(active.state));
  const isDone = Boolean(active?.state === 'done' && active.output);
  const isFailed = Boolean(failure || active?.state === 'failed');
  const isForm = !isRunning && !isDone && !isFailed;
  let content: ReactNode;

  if (active && isActiveExportState(active.state)) {
    content = (
      <div className="quiet-scrollbar min-h-0 overflow-y-auto p-3.5">
        <ExportProgress state={active.state} pct={active.pct ?? 0} onCancel={() => void panel.cancelExport()} />
      </div>
    );
  } else if (active?.state === 'done' && active.output) {
    const output = active.output;
    const earlier = isEarlierVersionExport(active.startedPlanHash ?? null, planHash);
    content = (
      <div className="quiet-scrollbar min-h-0 space-y-3 overflow-y-auto p-3.5">
        <div className="flex items-center gap-2.5 rounded-sm border border-border bg-muted/60 p-2.5">
          <span aria-hidden="true" className="flex shrink-0 text-success">
            <Icon icon={VideoFileGlyph} size="sm" color="inherit" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="type-caption font-semibold text-foreground">Export ready</p>
            <p className="truncate type-micro text-muted-foreground" title={output.fileName}>{output.fileName}</p>
          </div>
        </div>
        {earlier && (
          <p data-testid="export-earlier-version" className="rounded-sm border border-border bg-muted/60 px-2.5 py-1.5 type-caption text-muted-foreground">
            This export is of an earlier version.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
          <Button label="Export again" variant="ghost" size="sm" data-testid="export-again" onClick={panel.resetToForm} />
          <div className="flex items-center gap-1.5">
            <Button label="Show in Finder" variant="secondary" size="sm" data-testid="export-reveal" onClick={() => void panel.revealExport()} />
            <Button
              label="Open video"
              variant="primary"
              size="sm"
              data-testid="export-open-video"
              onClick={() => (overrideActivity ? props.onOpenViewer?.(output.handle, output.fileName, 'override') : panel.openViewer())}
            />
          </div>
        </div>
      </div>
    );
  } else if (failure || active?.state === 'failed') {
    const tail = failure?.stderrTail;
    content = (
      <div className="quiet-scrollbar min-h-0 space-y-3 overflow-y-auto p-3.5">
        <ErrorNotice status="error" title={formatExportErrorMessage(failure)} action={{ label: 'Try again', onClick: panel.tryAgain }} />
        <p className="type-caption text-muted-foreground">{formatExportErrorMessage(failure)}</p>
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
          {failure?.code === 'not_enough_memory' && panel.quality === 'standard' && (
            <Button
              label="Switch to Draft (720p)"
              variant="secondary"
              size="sm"
              onClick={() => { panel.setQuality('draft'); panel.tryAgain(); }}
            />
          )}
          {tail && (
            <Button
              label={panel.copiedDetails ? 'Copied' : 'Copy details'}
              variant="secondary"
              size="sm"
              data-testid="export-copy-details"
              onClick={() => void panel.copyDetails(tail)}
            />
          )}
          <Button label="Try again" variant="primary" size="sm" data-testid="export-try-again" onClick={panel.tryAgain} />
        </div>
      </div>
    );
  } else {
    content = <ExportSettings panel={panel} forceEstimating={forceEstimating} />;
  }

  return <ExportFrame fps={panel.fps} embedded={embedded} isForm={isForm} onClose={onClose}>{content}</ExportFrame>;
}
