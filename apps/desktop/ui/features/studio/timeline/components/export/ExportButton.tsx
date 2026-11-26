import { Suspense, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { Timeline } from 'exec-video/model';
import { AnchoredPopover } from '../../../../../components/AnchoredPopover.js';
import { ErrorNotice } from '../../../../../components/ErrorNotice.js';
import { showErrorToast } from '../../../../../components/toast.js';
import { ExportGlyph } from '../../../../../components/icons/index.js';
import { lazyWithRetry } from '../../../../../components/LazySurface.js';
import { LoadingIndicator } from '../../../../../components/LoadingIndicator.js';
import { studioExportReveal } from '../../../../../platform/tauri/studio/export.js';
import { useExportActivity } from '../../../runtime/useExportActivity.js';
import { formatExportErrorMessage, isActiveExportState } from '../../model/export-options.js';
import type { PopoverPlacement } from '../../model/popover-placement.js';

const LazyExportPanel = lazyWithRetry(() => import('./ExportPanel.js'));
const LazyExportViewer = lazyWithRetry(() => import('./ExportViewer.js'));

export interface ExportButtonProps {
  readonly projectId: string;
  readonly clientId: string;
  readonly projectTitle?: string | undefined;
  readonly timeline: Timeline;
  readonly planHash: string;
  readonly agentBusy?: boolean | undefined;
  /** Where the panel opens relative to the transport bar, which is its positioned ancestor. */
  readonly placement?: PopoverPlacement | undefined;
  /** Shows the icon alone while idle; progress text always shows. */
  readonly compact?: boolean | undefined;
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
  placement = 'below',
  compact = false,
}: ExportButtonProps) {
  const [open, setOpen] = useState(false);
  const [viewer, setViewer] = useState<ActiveViewerTarget | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const { activity, markSeen } = useExportActivity(projectId);
  const running = activity !== null && isActiveExportState(activity.state);

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      aria-label="Export video"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => setOpen((prev) => !prev)}
      className={`inline-flex h-6 min-w-6 cursor-pointer items-center justify-center gap-1.5 rounded-sm px-2 type-micro font-medium transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        running
          ? 'border border-primary/40 bg-accent text-primary tabular-nums interactive-surface'
          : 'bg-primary text-primary-foreground hover:bg-primary/90'
      }`}
    >
      <Icon icon={ExportGlyph} size="xsm" color="inherit" />
      <span className={`${compact && !running ? 'sr-only' : ''} ${running ? 'tabular-nums' : ''}`.trim()}>
        {running ? `Exporting ${Math.round(activity.pct)}%` : 'Export'}
      </span>
    </button>
  );

  return (
    <div className="inline-flex items-center">
      {compact && !running ? (
        <Tooltip content="Export video" hasHoverIndication={false}>{trigger}</Tooltip>
      ) : trigger}

      {!open && activity?.state === 'failed' && !activity.seen && (
        <ErrorNotice
          status="error"
          title={formatExportErrorMessage(activity.error)}
          action={{ label: 'Try again', onClick: () => { markSeen(); setOpen(true); } }}
          onDismiss={markSeen}
        />
      )}
      <AnchoredPopover
        open={open}
        anchor={triggerRef}
        label="Export video"
        width={320}
        placement={placement}
        align="end"
        onClose={() => setOpen(false)}
      >
        <Suspense
          fallback={
            <div className="p-4">
              <LoadingIndicator label="Loading export options…" size="sm" className="type-caption text-muted-foreground" />
            </div>
          }
        >
          <LazyExportPanel
            embedded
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
            onClose={() => {
              setOpen(false);
              triggerRef.current?.focus();
            }}
          />
        </Suspense>
      </AnchoredPopover>

      {viewer && (
        <Suspense fallback={null}>
          <LazyExportViewer
            projectId={projectId}
            handle={viewer.handle}
            fileName={viewer.fileName}
            onReveal={() => {
              void studioExportReveal({ job_id: viewer.jobId }).catch(() => {
                showErrorToast("Couldn't show video in Finder. Try again.", 'export:reveal');
              });
            }}
            onClose={() => {
              setViewer(null);
              triggerRef.current?.focus();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
