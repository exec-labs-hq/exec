import { Suspense, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import type { Timeline } from 'exec-video/model';
import { lazyWithRetry } from '../../../../../components/LazySurface.js';
import { studioExportReveal } from '../../../../../platform/tauri/studio/export.js';
import { useExportActivity } from '../../../runtime/useExportActivity.js';
import { isActiveExportState } from '../../model/export-options.js';

const LazyExportPanel = lazyWithRetry(() => import('./ExportPanel.js'));
const LazyExportViewer = lazyWithRetry(() => import('./ExportViewer.js'));

export interface ExportButtonProps {
  readonly projectId: string;
  readonly clientId: string;
  readonly projectTitle?: string | undefined;
  readonly timeline: Timeline;
  readonly planHash: string;
  readonly agentBusy?: boolean | undefined;
}

interface ActiveViewerTarget {
  readonly handle: string;
  readonly fileName: string;
  readonly jobId: string;
}

export function ExportButton({
  projectId,
  clientId,
  projectTitle = 'video',
  timeline,
  planHash,
  agentBusy,
}: ExportButtonProps) {
  const [open, setOpen] = useState(false);
  const [viewer, setViewer] = useState<ActiveViewerTarget | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const { activity } = useExportActivity(projectId);

  const running = activity !== null && isActiveExportState(activity.state);

  useEffect(() => {
    if (!open) return;
    const doc = anchorRef.current?.ownerDocument ?? document;
    const onPointerDown = (ev: PointerEvent) => {
      const el = anchorRef.current;
      if (el && ev.target instanceof Node && !el.contains(ev.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !viewer) {
        setOpen(false);
      }
    };
    doc.addEventListener('pointerdown', onPointerDown);
    doc.addEventListener('keydown', onKeyDown);
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown);
      doc.removeEventListener('keydown', onKeyDown);
    };
  }, [open, viewer]);

  return (
    <div ref={anchorRef} className="relative inline-flex items-center">
      <button
        type="button"
        aria-label="Export video"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex h-6 items-center gap-1 rounded-sm px-2 type-micro font-medium transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none ${
          running
            ? 'border border-primary/40 bg-accent text-primary'
            : 'bg-primary text-primary-foreground hover:bg-primary/90'
        }`}
      >
        <Download size={12} />
        <span>{running ? `Exporting ${Math.round(activity.pct)}%` : 'Export'}</span>
      </button>

      {open && (
        <div className="absolute right-0 top-8 z-40">
          <Suspense
            fallback={
              <div className="w-72 rounded-card border border-border bg-canvas-panel p-3 type-micro text-muted-foreground shadow-canvas-panel">
                Loading export options...
              </div>
            }
          >
            <LazyExportPanel
              projectId={projectId}
              clientId={clientId}
              projectTitle={projectTitle}
              timeline={timeline}
              planHash={planHash}
              agentBusy={agentBusy}
              onOpenViewer={(handle, fileName, jobId) => {
                setOpen(false);
                setViewer({ handle, fileName, jobId });
              }}
              onClose={() => setOpen(false)}
            />
          </Suspense>
        </div>
      )}

      {viewer && (
        <Suspense fallback={null}>
          <LazyExportViewer
            projectId={projectId}
            handle={viewer.handle}
            fileName={viewer.fileName}
            onReveal={() => {
              void studioExportReveal({ job_id: viewer.jobId }).catch(() => {});
            }}
            onClose={() => setViewer(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
