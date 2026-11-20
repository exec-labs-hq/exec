import { Suspense, useEffect, useState } from 'react';
import { Film, Sparkles } from 'lucide-react';
import type { ProjectDoc } from '@exec-studio/sync';
import { lazyWithRetry } from '../../../../components/LazySurface.js';
import { studioExportReveal } from '../../../../platform/tauri/studio/export.js';
import { useExportActivity } from '../../runtime/useExportActivity.js';
import {
  exportPhaseLabel,
  formatExportErrorMessage,
  isActiveExportState,
} from '../../timeline/model/export-options.js';

const LazyExportViewer = lazyWithRetry(() => import('../../timeline/components/export/ExportViewer.js'));

export interface ActivityPanelProps {
  readonly projectId: string;
  readonly project: ProjectDoc | null;
}

interface GenerationRowItem {
  readonly id: string;
  readonly prompt: string;
  readonly model: string;
  readonly state: string;
}

function readGenerationRows(project: ProjectDoc | null): GenerationRowItem[] {
  if (!project) return [];
  const items: GenerationRowItem[] = [];
  for (const [id, record] of project.generations) {
    const state = String(record.get('state') ?? 'pending');
    const prompt = String(record.get('prompt') ?? 'Generation').slice(0, 40);
    const model = String(record.get('model') ?? '');
    items.push({ id, prompt, model, state });
  }
  return items;
}

export function ActivityPanel({ projectId, project }: ActivityPanelProps) {
  const { activity, cancel, reveal, markSeen } = useExportActivity(projectId);
  const [, setGenTick] = useState(0);
  const [viewer, setViewer] = useState<{ handle: string; fileName: string; jobId: string } | null>(null);

  useEffect(() => {
    if (!project) return;
    const onGen = () => setGenTick((v) => v + 1);
    project.generations.observeDeep(onGen);
    return () => project.generations.unobserveDeep(onGen);
  }, [project]);

  const genRows = readGenerationRows(project);
  const inProgressGen = genRows.filter((r) => r.state === 'pending' || r.state === 'running');
  const reviewGen = genRows.filter((r) => r.state === 'done' || r.state === 'failed');
  const exportRunning = activity !== null && isActiveExportState(activity.state);
  const exportReview = activity !== null && !exportRunning && (activity.state === 'done' || activity.state === 'failed') && !activity.seen;
  const hasAny = exportRunning || exportReview || inProgressGen.length > 0 || reviewGen.length > 0;

  return (
    <section
      aria-label="Activity"
      data-testid="studio-activity-panel"
      className="flex w-72 shrink-0 flex-col overflow-hidden rounded-card border border-border bg-canvas-panel text-foreground shadow-canvas-panel"
    >
      <header className="border-b border-border px-3 py-2">
        <h3 className="type-caption font-medium text-foreground">Activity</h3>
      </header>

      {!hasAny && (
        <p className="px-3 py-4 type-micro text-muted-foreground">No active exports or generations.</p>
      )}

      {(exportRunning || inProgressGen.length > 0) && (
        <div>
          <div className="border-b border-border bg-muted/40 px-3 py-1 type-micro font-medium text-muted-foreground">
            In progress
          </div>
          {exportRunning && activity && (
            <div data-testid="activity-export-row" className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Film size={13} className="shrink-0 text-primary" />
                <div className="min-w-0">
                  <p className="truncate type-micro font-medium text-foreground">Video export</p>
                  <p className="truncate type-micro text-muted-foreground tabular-nums">
                    {exportPhaseLabel(activity.state)} · {Math.round(activity.pct)}%
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => void cancel()}
                className="shrink-0 rounded-sm border border-border bg-control px-2 py-0.5 type-micro text-foreground hover:bg-accent">
                Cancel
              </button>
            </div>
          )}
          {inProgressGen.map((row) => (
            <div key={row.id} className="flex items-center gap-2 border-b border-border px-3 py-2">
              <Sparkles size={13} className="shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="truncate type-micro text-foreground">{row.prompt}</p>
                <p className="truncate type-micro text-muted-foreground">{row.model ? `${row.model} · ` : ''}{row.state === 'pending' ? 'Queued' : 'Generating'}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {(exportReview || reviewGen.length > 0) && (
        <div>
          <div className="border-b border-border bg-muted/40 px-3 py-1 type-micro font-medium text-muted-foreground">
            Needs review
          </div>
          {exportReview && activity && (
            <div data-testid="activity-export-row" className="flex flex-col gap-1.5 border-b border-border px-3 py-2">
              <div className="flex items-center gap-2">
                <Film size={13} className="shrink-0 text-muted-foreground" />
                <span className="truncate type-micro font-medium text-foreground">
                  {activity.state === 'done' ? activity.output?.fileName ?? 'Video export' : 'Video export failed'}
                </span>
              </div>
              {activity.state === 'failed' ? (
                <p className="type-micro text-destructive">{formatExportErrorMessage(activity.error)}</p>
              ) : (
                <div className="flex items-center gap-1.5">
                  {activity.output && (
                    <button type="button" onClick={() => { markSeen(); setViewer({ handle: activity.output!.handle, fileName: activity.output!.fileName, jobId: activity.jobId }); }}
                      className="rounded-sm bg-primary px-2 py-0.5 type-micro font-medium text-primary-foreground hover:bg-primary/90">
                      Open video
                    </button>
                  )}
                  <button type="button" onClick={() => { markSeen(); void reveal(); }}
                    className="rounded-sm border border-border bg-control px-2 py-0.5 type-micro text-foreground hover:bg-accent">
                    Show in Finder
                  </button>
                </div>
              )}
            </div>
          )}
          {reviewGen.map((row) => (
            <div key={row.id} className="flex items-center gap-2 border-b border-border px-3 py-2">
              <Sparkles size={13} className="shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate type-micro text-foreground">{row.prompt}</p>
                <p className="truncate type-micro text-muted-foreground">{row.state === 'failed' ? 'Failed' : 'Needs review'}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {viewer && (
        <Suspense fallback={null}>
          <LazyExportViewer
            projectId={projectId}
            handle={viewer.handle}
            fileName={viewer.fileName}
            onReveal={() => { void studioExportReveal({ job_id: viewer.jobId }).catch(() => {}); }}
            onClose={() => setViewer(null)}
          />
        </Suspense>
      )}
    </section>
  );
}
