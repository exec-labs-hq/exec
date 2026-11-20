import type { Timeline } from 'exec-video/model';
import type { StudioExportState, StudioExportError, StudioExportOutput } from '../../../../../platform/tauri/studio/export.js';
import {
  formatExportErrorMessage,
  formatExportEstimateLine,
  isActiveExportState,
  isEarlierVersionExport,
} from '../../model/export-options.js';
import { useExportPanel } from '../../runtime/useExportPanel.js';
import { ExportProgress } from './ExportProgress.js';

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
  readonly forceEstimating?: boolean | undefined;
  readonly overrideActivity?: ExportPanelOverrideState | undefined;
  readonly onOpenViewer?: ((handle: string, fileName: string, jobId: string) => void) | undefined;
  readonly onClose: () => void;
}

export default function ExportPanel(props: ExportPanelProps) {
  const { planHash, forceEstimating = false, overrideActivity } = props;
  const panel = useExportPanel(props);
  const active = overrideActivity ?? panel.activity;
  const failure = active?.state === 'failed' ? active.error ?? null : panel.submitError;
  const segBtn = (on: boolean) =>
    `flex-1 whitespace-nowrap rounded-compact-control px-2 py-1 type-micro transition-colors duration-(--duration-fast) ${
      on ? 'bg-control font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
    }`;

  if (active && isActiveExportState(active.state)) {
    return (
      <div role="dialog" aria-label="Export video" data-testid="export-panel" className="w-80 shrink-0 rounded-card border border-border bg-canvas-panel p-3 text-foreground shadow-canvas-panel">
        <ExportProgress state={active.state} pct={active.pct ?? 0} onCancel={() => void panel.cancelExport()} />
      </div>
    );
  }

  if (active?.state === 'done' && active.output) {
    const earlier = isEarlierVersionExport(active.startedPlanHash ?? null, active.output.planHash, planHash);
    return (
      <div role="dialog" aria-label="Export video" data-testid="export-panel" className="flex w-80 shrink-0 flex-col gap-2.5 rounded-card border border-border bg-canvas-panel p-3 text-foreground shadow-canvas-panel">
        <div className="space-y-0.5">
          <p className="type-caption font-medium text-foreground">Export ready</p>
          <p className="truncate type-micro text-muted-foreground">{active.output.fileName}</p>
        </div>
        {earlier && (
          <p data-testid="export-earlier-version" className="rounded-sm border border-border bg-muted px-2 py-1.5 type-micro text-muted-foreground">
            This export is of an earlier version.
          </p>
        )}
        <div className="flex flex-col gap-1.5">
          <button type="button" data-testid="export-open-video" onClick={() => (overrideActivity ? props.onOpenViewer?.(active.output!.handle, active.output!.fileName, 'override') : panel.openViewer())}
            className="w-full whitespace-nowrap rounded-sm bg-primary px-2.5 py-1.5 type-caption font-medium text-primary-foreground transition-colors duration-(--duration-fast) hover:bg-primary/90 focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none">
            Open video
          </button>
          <div className="flex items-center gap-1.5">
            <button type="button" data-testid="export-reveal" onClick={() => void panel.revealExport()}
              className="flex-1 whitespace-nowrap rounded-sm border border-border bg-control px-2 py-1 type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-accent">
              Show in Finder
            </button>
            <button type="button" data-testid="export-again" onClick={panel.resetToForm}
              className="flex-1 whitespace-nowrap rounded-sm border border-border bg-control px-2 py-1 type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-accent">
              Export again
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (failure || active?.state === 'failed') {
    const message = formatExportErrorMessage(failure);
    const tail = failure?.stderrTail;
    return (
      <div role="dialog" aria-label="Export video" data-testid="export-panel" className="flex w-80 shrink-0 flex-col gap-2.5 rounded-card border border-border bg-canvas-panel p-3 text-foreground shadow-canvas-panel">
        <p role="alert" className="type-caption text-destructive">{message}</p>
        {failure?.code === 'not_enough_memory' && panel.quality === 'standard' && (
          <button type="button" onClick={() => { panel.setQuality('draft'); panel.tryAgain(); }}
            className="w-full whitespace-nowrap rounded-sm border border-border bg-muted px-2 py-1 type-micro text-foreground hover:bg-accent">
            Switch to Draft (720p)
          </button>
        )}
        <div className="flex items-center gap-1.5">
          <button type="button" data-testid="export-try-again" onClick={panel.tryAgain}
            className="flex-1 whitespace-nowrap rounded-sm bg-primary px-2.5 py-1 type-caption font-medium text-primary-foreground hover:bg-primary/90">
            Try again
          </button>
          {tail && (
            <button type="button" data-testid="export-copy-details" onClick={() => void panel.copyDetails(tail)}
              className="whitespace-nowrap rounded-sm border border-border bg-control px-2.5 py-1 type-caption text-foreground hover:bg-accent">
              {panel.copiedDetails ? 'Copied' : 'Copy details'}
            </button>
          )}
        </div>
      </div>
    );
  }

  const folderName = panel.folder ? panel.folder.split('/').filter(Boolean).pop() ?? 'Custom' : 'Downloads';
  return (
    <div role="dialog" aria-label="Export video" data-testid="export-panel" className="flex w-80 shrink-0 flex-col gap-2.5 rounded-card border border-border bg-canvas-panel p-3 text-foreground shadow-canvas-panel">
      <div className="space-y-1">
        <div className="flex items-center justify-between type-micro text-muted-foreground">
          <span>Size</span>
          <span className="tabular-nums">{panel.fps} fps</span>
        </div>
        <div role="radiogroup" aria-label="Export size" className="flex rounded-sm border border-border bg-muted p-0.5">
          {panel.sizes.map((opt) => (
            <button key={opt.value} type="button" role="radio" data-testid="export-size-option" aria-checked={panel.size === opt.value}
              onClick={() => panel.setSize(opt.value)} className={segBtn(panel.size === opt.value)}>
              {opt.label}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-1">
        <span className="type-micro text-muted-foreground">Quality</span>
        <div role="radiogroup" aria-label="Export quality" className="flex rounded-sm border border-border bg-muted p-0.5">
          {(['standard', 'draft'] as const).map((q) => (
            <button key={q} type="button" role="radio" aria-checked={panel.quality === q} onClick={() => panel.setQuality(q)} className={segBtn(panel.quality === q)}>
              {q === 'standard' ? 'Standard' : 'Draft'}
            </button>
          ))}
        </div>
      </div>
      <label className="space-y-1">
        <span className="type-micro text-muted-foreground">Name</span>
        <input type="text" aria-label="Export file name" value={panel.customName} onChange={(e) => panel.setCustomName(e.target.value)}
          placeholder={panel.projectTitle || 'video'} className="w-full rounded-sm border border-border bg-control px-2 py-1 type-caption text-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary" />
      </label>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate type-micro text-muted-foreground">Folder: <strong className="font-medium text-foreground">{folderName}</strong></span>
        <div className="flex shrink-0 items-center gap-1">
          {panel.folder && <button type="button" onClick={() => panel.setFolder(null)} className="rounded-sm px-1.5 py-0.5 type-micro text-muted-foreground hover:bg-accent hover:text-foreground">Downloads</button>}
          <button type="button" data-testid="export-choose-folder" onClick={() => void panel.chooseFolder()} className="rounded-sm border border-border bg-control px-2 py-0.5 type-micro text-foreground hover:bg-accent">Choose...</button>
        </div>
      </div>
      <p data-testid="export-estimate-line" className="type-micro text-muted-foreground">
        {forceEstimating || panel.estimating ? 'Estimating...' : panel.estimate ? formatExportEstimateLine(panel.estimate) : 'Add clips to estimate export time.'}
      </p>
      {panel.agentBusy && <p role="status" className="rounded-sm border border-border bg-muted px-2 py-1.5 type-micro text-muted-foreground">The agent is still editing the timeline.</p>}
      {!panel.agentBusy && panel.pendingClips && !panel.exportWithoutPending && (
        <div className="space-y-1 rounded-sm border border-border bg-muted p-2">
          <p className="type-micro text-muted-foreground">Some clips are still generating.</p>
          <button type="button" data-testid="export-without-pending" onClick={() => panel.setExportWithoutPending(true)} className="type-micro font-medium text-primary hover:underline">
            Export without pending clips
          </button>
        </div>
      )}
      {!panel.agentBusy && panel.pendingClips && panel.exportWithoutPending && (
        <p role="status" className="rounded-sm border border-border bg-muted px-2 py-1.5 type-micro text-muted-foreground">Pending clips will appear as black gaps.</p>
      )}
      <button type="button" data-testid="export-submit" disabled={!panel.canSubmit} onClick={() => void panel.startExport()}
        className="w-full rounded-sm bg-primary px-3 py-1.5 type-caption font-medium text-primary-foreground transition-colors duration-(--duration-fast) hover:bg-primary/90 focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50">
        Export
      </button>
    </div>
  );
}
