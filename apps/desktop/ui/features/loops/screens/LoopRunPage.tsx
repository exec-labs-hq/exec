import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LoopGlyph, OpenRefGlyph } from '../../../components/icons/index.js';
import {
  extractHostIdFromId,
  isRemoteHostId,
  useSshHosts,
} from '../../../entities/ssh-host/public.js';
import { HostStatusBadge } from '../../hosts/public.js';
import { LoopRunAnswerBox } from '../components/LoopRunAnswerBox.js';
import { LoopRunConversation } from '../components/LoopRunConversation.js';
import { LoopRunDetails } from '../components/LoopRunDetails.js';
import { LoopRunIssue } from '../components/LoopRunIssue.js';
import { LoopRunProgress } from '../components/LoopRunProgress.js';
import { LoopRunResult } from '../components/LoopRunResult.js';
import { LoopRunStepper } from '../components/LoopRunStepper.js';
import { LoopRunTimeline } from '../components/LoopRunTimeline.js';
import { COLUMN, LoopBackButton, LoopsHeader, LoopsScreen } from '../components/LoopSurfaceLayout.js';
import { StatePill } from '../components/LoopSurfaceState.js';
import { isolationModeLabel } from '../model/contracts.js';
import { loopHostStatus } from '../model/loop-configuration.js';
import { loopRunSnapshotState } from '../model/loop-state.js';
import { formatMoment } from '../model/loop-time-formatters.js';
import {
  sandboxCheckpointSummary,
  type LoopRunPageProps,
  type LoopRunSnapshot,
} from '../model/run-page.js';
import { useLoopRun } from '../runtime/useLoopRun.js';
import { useLoopRunResume } from '../runtime/useLoopRunResume.js';
import { useRunNeighbours } from '../runtime/useRunNeighbours.js';

/** Every notice opens this read-only result first; only Resume enters a new session. */
export function LoopRunPage(props: LoopRunPageProps): React.JSX.Element {
  const { hostById, loading: hostsLoading } = useSshHosts();
  const hostId = extractHostIdFromId(props.loopId);
  const hostStatus = loopHostStatus(hostId, hostById(hostId), hostsLoading);
  const { snapshot, loading, error, refresh } = useLoopRun(props.loopId, props.runId);
  const resume = useLoopRunResume(props, snapshot, refresh);
  const neighbours = useRunNeighbours(props.loopId, props.runId);
  const workspace = snapshot?.workspace;
  const badge = snapshot ? loopRunSnapshotState(snapshot) : null;
  const activeIsolation = snapshot?.run.isolationMode ?? snapshot?.loop.isolationMode;
  const checkpoint = snapshot ? sandboxCheckpointSummary(snapshot.run) : null;
  return (
    <LoopsScreen>
      <div className={`${COLUMN} flex flex-col gap-4`}>
        <div className="flex items-center justify-between gap-3">
          <LoopBackButton label="Back to Loop" onClick={props.onBack} />
          <LoopRunStepper neighbours={neighbours} onOpenRun={(runId) => props.onOpenRun(props.loopId, runId)} />
        </div>

        {snapshot && badge ? (
          <>
            <LoopsHeader
              eyebrow={(
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Icon icon={LoopGlyph} size="xsm" color="inherit" />
                  <span className="truncate">{snapshot.loop.name}</span>
                  <span aria-hidden="true" className="opacity-40">/</span>
                  <span className="shrink-0">Run #{snapshot.run.number}</span>
                  {isRemoteHostId(hostId) && (
                    <>
                      <span aria-hidden="true" className="opacity-40">/</span>
                      <HostStatusBadge hostId={hostId} />
                    </>
                  )}
                </span>
              )}
              title={`Run ${snapshot.run.number}`}
              badge={(
                <span className="inline-flex items-center gap-1.5">
                  <StatePill tone={badge.tone} label={badge.label} />
                  {activeIsolation && (
                    <StatePill tone="neutral" label={isolationModeLabel(activeIsolation)} />
                  )}
                </span>
              )}
              subtitle={(
                <span>
                  {snapshot.pause?.title ?? resultLabel(snapshot.run.outcome, snapshot.run.phase)}
                  {' - '}
                  {formatMoment(snapshot.run.endedAtMs ?? snapshot.run.startedAtMs)}
                </span>
              )}
              actions={(
                <>
                  {!snapshot.pause && workspace && (
                    <Button
                      label={workspace.archived ? 'Workspace archived' : 'Open workspace'}
                      variant="secondary"
                      size="sm"
                      icon={!workspace.archived ? <Icon icon={OpenRefGlyph} size="xsm" color="inherit" /> : undefined}
                      isDisabled={workspace.archived || !workspace.conversationId}
                      onClick={() => {
                        if (!workspace.archived && workspace.conversationId) {
                          props.onOpenWorkspace(workspace.threadId, workspace.conversationId);
                        }
                      }}
                    />
                  )}
                  {snapshot.run.resumedBy && resume.stage === 'idle' && (
                    <Button
                      label="Open resumed run"
                      variant="secondary"
                      size="sm"
                      icon={<Icon icon={OpenRefGlyph} size="xsm" color="inherit" />}
                      onClick={() => props.onOpenRun(props.loopId, snapshot.run.resumedBy!)}
                    />
                  )}
                </>
              )}
            />

            {hostStatus.offlineNotice && (
              <Banner
                status="warning"
                title={hostStatus.offlineNotice}
                description="Showing the latest available Run snapshot."
              />
            )}
            {checkpoint && (
              <section className="rounded-card border border-border bg-card/40 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="type-caption font-medium text-foreground">{checkpoint.label}</span>
                  {snapshot.run.sandboxProfile && (
                    <span className="font-mono type-hint normal-case tracking-normal text-muted-foreground">
                      {snapshot.run.sandboxProfile}
                    </span>
                  )}
                </div>
                <p className="mt-1 type-caption text-muted-foreground">{checkpoint.detail}</p>
              </section>
            )}
            {error && <ErrorNotice title={error} />}

            {snapshot.pause && <LoopRunIssue pause={snapshot.pause} />}
            {(!snapshot.pause || snapshot.report) && (
              <LoopRunResult
                title={resultTitle(snapshot)}
                report={snapshot.report ?? snapshot.summary}
                fallback={resultLabel(snapshot.run.outcome, snapshot.run.phase)}
              />
            )}
            <LoopRunConversation conversationId={workspace?.conversationId ?? null} />
            <LoopRunTimeline events={snapshot.events} />
            {snapshot.pause?.detail && <LoopRunDetails detail={snapshot.pause.detail} />}

            <LoopRunProgress state={resume} />
            {((snapshot.pause && (snapshot.run.resumedBy === null || resume.answer.length > 0))
              || resume.stage !== 'idle') ? (
              <LoopRunAnswerBox required={snapshot.resume.messageRequired} state={resume} />
            ) : null}
          </>
        ) : (
          <>
            <LoopsHeader title="Run" />
            {loading ? (
              <div role="status" className="rounded-card border border-border bg-card/40 px-4 py-6 text-center type-caption text-muted-foreground">
                Loading Run...
              </div>
            ) : (
              <>
                <ErrorNotice
                  title={error ?? 'This Run is unavailable.'}
                  action={{ label: 'Try again', onClick: () => refresh() }}
                />
                <div className="flex justify-center py-6">
                  <Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} />
                </div>
              </>
            )}
          </>
        )}
      </div>
    </LoopsScreen>
  );
}

function resultTitle({ run, pause }: LoopRunSnapshot): string {
  if (pause || run.verdict === 'blocked') return 'Report so far';
  if (run.phase !== 'settled') return 'Result';
  return run.verdict === 'continue' ? 'Handoff to next Run' : 'Final result';
}

function resultLabel(outcome: string | null, phase: string): string {
  switch (outcome) {
    case 'succeeded': return 'Run completed.';
    case 'failed': return 'Run ended with an issue.';
    case 'stopped': return 'Run stopped.';
    case 'time_limit_exceeded': return 'Time limit reached.';
    default:
      return phase === 'queued' || phase === 'preparing'
        ? 'Preparing the workspace.'
        : phase === 'running'
          ? 'Working in its own workspace.'
          : phase === 'needs_human'
            ? 'The agent needs your answer.'
            : 'Run finished.';
  }
}
