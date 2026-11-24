import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { CheckGlyph, DocumentGlyph, LoopGlyph, OpenRefGlyph } from '../../../components/icons/index.js';
import { MarkdownPreview } from '../../workspace/public.js';
import { LoopRunAnswerBox } from '../components/LoopRunAnswerBox.js';
import { LoopRunDetails } from '../components/LoopRunDetails.js';
import { LoopRunIssue } from '../components/LoopRunIssue.js';
import { LoopRunProgress } from '../components/LoopRunProgress.js';
import { LoopRunTimeline } from '../components/LoopRunTimeline.js';
import { COLUMN, LoopBackButton, LoopsHeader, LoopsScreen } from '../components/LoopSurfaceLayout.js';
import { SECTION_LABEL, StatePill } from '../components/LoopSurfaceState.js';
import { loopRunSnapshotState } from '../model/loop-state.js';
import { formatMoment } from '../model/loop-time-formatters.js';
import type { LoopRunPageProps } from '../model/run-page.js';
import { useLoopRun } from '../runtime/useLoopRun.js';
import { useLoopRunResume } from '../runtime/useLoopRunResume.js';

/** Every notice opens this read-only result first; only Resume enters a new session. */
export function LoopRunPage(props: LoopRunPageProps): React.JSX.Element {
  const { snapshot, loading, error, refresh } = useLoopRun(props.loopId, props.runId);
  const resume = useLoopRunResume(props, snapshot, refresh);
  const workspace = snapshot?.workspace;
  const badge = snapshot ? loopRunSnapshotState(snapshot) : null;

  return (
    <LoopsScreen>
      <div className={`${COLUMN} flex flex-col gap-4`}>
        <LoopBackButton label="Back to Loop" onClick={props.onBack} />

        {snapshot && badge ? (
          <>
            <LoopsHeader
              eyebrow={(
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Icon icon={LoopGlyph} size="xsm" color="inherit" />
                  <span className="truncate">{snapshot.loop.name}</span>
                  <span aria-hidden="true" className="opacity-40">/</span>
                  <span className="shrink-0">Run #{snapshot.run.number}</span>
                </span>
              )}
              title={`Run ${snapshot.run.number}`}
              badge={<StatePill tone={badge.tone} label={badge.label} />}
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

            {error && <ErrorNotice title={error} />}

            {snapshot.pause ? (
              <LoopRunIssue pause={snapshot.pause} />
            ) : (
              <section className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
                <div className="flex items-center gap-2 bg-muted/20 px-4 py-2.5">
                  <span className="flex text-muted-foreground">
                    <Icon icon={CheckGlyph} size="xsm" color="inherit" />
                  </span>
                  <h2 className={SECTION_LABEL}>Result</h2>
                </div>
                <p className="px-4 py-3.5 text-[13px] text-foreground">
                  {resultLabel(snapshot.run.outcome, snapshot.run.phase)}
                </p>
              </section>
            )}

            <LoopRunTimeline events={snapshot.events} />
            {snapshot.pause?.detail && <LoopRunDetails detail={snapshot.pause.detail} />}

            {snapshot.report && (
              <section className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
                <div className="flex items-center gap-2 bg-muted/20 px-4 py-2.5">
                  <span className="flex text-muted-foreground">
                    <Icon icon={DocumentGlyph} size="xsm" color="inherit" />
                  </span>
                  <h2 className={SECTION_LABEL}>Report</h2>
                </div>
                <div className="px-4 py-4">
                  <MarkdownPreview content={snapshot.report} />
                </div>
              </section>
            )}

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
              <div role="status" className="rounded-card border border-border bg-card/40 px-4 py-6 text-center text-[12.5px] text-muted-foreground">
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
