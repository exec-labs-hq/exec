import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import {
  EditGlyph,
  FolderGlyph,
  OpenRefGlyph,
  PlayGlyph,
  TargetGlyph,
} from '../../../components/icons/index.js';
import {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  isRemoteHostId,
  useSshHosts,
} from '../../../entities/ssh-host/public.js';
import { HostStatusBadge } from '../../hosts/public.js';
import { LoopDetailOverflowMenu } from '../components/LoopDetailOverflowMenu.js';
import { LoopPlanFact } from '../components/LoopPlanFact.js';
import { LoopRunsSection } from '../components/LoopRunsSection.js';
import { COLUMN, LoopBackButton, LoopsHeader, LoopsScreen } from '../components/LoopSurfaceLayout.js';
import { Fact, SECTION_LABEL, StatePill } from '../components/LoopSurfaceState.js';
import { effectiveIsolationMode, isolationModeLabel } from '../model/contracts.js';
import { loopHostStatus } from '../model/loop-configuration.js';
import type { LoopDetailPageProps } from '../model/loop-detail.js';
import { scheduleSummary } from '../model/loop-presentation.js';
import { loopState } from '../model/loop-state.js';
import { formatDuration, formatMoment } from '../model/loop-time-formatters.js';
/** A Loop holds the recurring definition and displays its authoritative execution log. */
export function LoopDetailPage({
  loop,
  workspaceThreads,
  onOpenPlan,
  busy,
  onBack,
  onEdit,
  onTogglePause,
  onDelete,
  onRun,
  onOpenRun,
  onOpenWorkspace,
  startStatus,
  startError,
}: LoopDetailPageProps): React.JSX.Element {
  const { hostById, loading: hostsLoading } = useSshHosts();
  const loopHost = extractHostIdFromId(loop.id);
  const hostId = loopHost !== LOCAL_HOST_ID ? loopHost : extractHostIdFromId(loop.projectId);
  const hostStatus = loopHostStatus(hostId, hostById(hostId), hostsLoading);
  const isolationLabel = isolationModeLabel(effectiveIsolationMode(loop.settings));
  const schedule = loop.schedule;
  const state = loopState(loop);
  const liveMutationsDisabled = busy || hostStatus.offline;
  const primaryLabel = onOpenWorkspace
    ? 'Open workspace'
    : busy && startStatus
      ? 'Preparing...'
      : !loop.schedule && loop.completedAtMs
        ? 'Run again'
        : 'Run now';
  return (
    <LoopsScreen>
      <div className={`${COLUMN} flex flex-col gap-4`}>
        <LoopBackButton label="Loops" onClick={onBack} />

        <LoopsHeader
          title={loop.name}
          badge={<StatePill tone={state.tone} label={state.label} title={state.title} />}
          subtitle={(
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span>{scheduleSummary(schedule)}</span>
              <span aria-hidden="true" className="opacity-40">/</span>
              <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
                <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                <span>{loop.projectName}</span>
              </span>
              {isRemoteHostId(hostId) && (
                <>
                  <span aria-hidden="true" className="opacity-40">/</span>
                  <HostStatusBadge hostId={hostId} />
                </>
              )}
            </span>
          )}
          actions={(
            <>
              <Button
                label={primaryLabel}
                variant="primary"
                size="sm"
                icon={<Icon icon={onOpenWorkspace ? OpenRefGlyph : PlayGlyph} size="xsm" color="inherit" />}
                isDisabled={liveMutationsDisabled}
                onClick={onOpenWorkspace ?? onRun}
              />
              <Button
                label="Edit"
                variant="secondary"
                size="sm"
                icon={<Icon icon={EditGlyph} size="xsm" color="inherit" />}
                isDisabled={busy}
                onClick={onEdit}
              />
              <LoopDetailOverflowMenu
                loop={loop}
                disabled={hostStatus.offline}
                onTogglePause={onTogglePause}
                onDelete={onDelete}
              />
            </>
          )}
        />

        {hostStatus.offlineNotice && (
          <Banner
            status="warning"
            title={hostStatus.offlineNotice}
            description="Saved settings and cached Run history remain visible. Reconnect the host to run or pause this Loop."
          />
        )}
        {state.label === 'Needs you' && (
          <Banner
            status="warning"
            title="This Loop paused and needs your attention."
            description="Open the latest Run to answer the agent or review what stopped it."
            endContent={loop.latestRunId ? (
              <Button
                label="View Run"
                variant="secondary"
                size="sm"
                icon={<Icon icon={OpenRefGlyph} size="xsm" color="inherit" />}
                onClick={() => onOpenRun?.(loop.latestRunId!)}
              />
            ) : undefined}
          />
        )}
        {startStatus && <p role="status" className="type-caption text-muted-foreground">{startStatus}</p>}
        {startError && <ErrorNotice title={startError} />}

        <section className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
          <div className="flex items-center gap-2 bg-muted/20 px-4 py-2.5">
            <span className="flex text-muted-foreground">
              <Icon icon={TargetGlyph} size="xsm" color="inherit" />
            </span>
            <h2 className={SECTION_LABEL}>Goal</h2>
          </div>
          <div className="px-4 py-3.5">
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
              {loop.goal}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-4 bg-muted/10 px-4 py-3.5 sm:grid-cols-6">
            <Fact label="Project">{loop.projectName}</Fact>
            <Fact label="Isolation">{isolationLabel}</Fact>
            <Fact label="Schedule">{scheduleSummary(schedule)}</Fact>
            <Fact label="Next due">{loop.state === 'paused' ? 'Paused' : formatMoment(loop.nextDueAtMs)}</Fact>
            <Fact label="Plan"><LoopPlanFact loop={loop} threads={workspaceThreads} onOpenPlan={onOpenPlan} /></Fact>
            <Fact label="Time limit">{formatDuration(loop.timeLimitSeconds)}</Fact>
          </div>
        </section>

        <LoopRunsSection loopId={loop.id} scheduled={schedule !== null} onOpenRun={onOpenRun} />
      </div>
    </LoopsScreen>
  );
}
