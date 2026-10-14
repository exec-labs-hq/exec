import { Button } from '@astryxdesign/core/Button';
import { MarkdownPreview } from '../../workspace/public.js';
import type { LoopRunPageProps } from '../model/run-page.js';
import { useLoopRun } from '../runtime/useLoopRun.js';
import { useLoopRunResume } from '../runtime/useLoopRunResume.js';
import { LoopRunIssue } from '../components/LoopRunIssue.js';
import { LoopRunTimeline } from '../components/LoopRunTimeline.js';
import { LoopRunDetails } from '../components/LoopRunDetails.js';
import { LoopRunAnswerBox } from '../components/LoopRunAnswerBox.js';
import { LoopRunProgress } from '../components/LoopRunProgress.js';
import { COLUMN, LoopsHeader, LoopsScreen } from '../components/LoopSurfaceLayout.js';
import { Panel } from '../components/LoopSurfaceCards.js';
import { formatMoment } from '../model/loop-time-formatters.js';

/** Every notice opens this read-only result first; only Resume enters a new session. */
export function LoopRunPage(props: LoopRunPageProps): React.JSX.Element {
  const { snapshot, loading, error, refresh } = useLoopRun(props.loopId, props.runId);
  const resume = useLoopRunResume(props, snapshot, refresh);
  const workspace = snapshot?.workspace;
  return (
    <LoopsScreen>
      <div className={`${COLUMN} space-y-4`}>
        <button type="button" className="rounded-sm text-[12px] text-muted-foreground outline-none interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={props.onBack}>Back to Loop</button>
        {snapshot ? <>
          <LoopsHeader eyebrow={<span>Loops / {snapshot.loop.name} / Run {snapshot.run.number}</span>} title={`Run ${snapshot.run.number}`} subtitle={<span>{snapshot.pause?.title ?? resultLabel(snapshot.run.outcome, snapshot.run.phase)} - {formatMoment(snapshot.run.endedAtMs ?? snapshot.run.startedAtMs)}</span>} />
          {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
          {snapshot.pause ? <LoopRunIssue pause={snapshot.pause} /> : <Panel title="Result"><p className="px-3.5 py-3 text-[12.5px] text-foreground">{resultLabel(snapshot.run.outcome, snapshot.run.phase)}</p></Panel>}
          <LoopRunTimeline events={snapshot.events} />
          {snapshot.pause?.detail && <LoopRunDetails detail={snapshot.pause.detail} />}
          {snapshot.report && <Panel title="Report"><div className="px-3.5 py-3"><MarkdownPreview content={snapshot.report} /></div></Panel>}
          <LoopRunProgress state={resume} />
          {(snapshot.pause && (snapshot.run.resumedBy === null || resume.answer.length > 0)) || resume.stage !== 'idle' ? <LoopRunAnswerBox required={snapshot.resume.messageRequired} state={resume} /> : null}
          {!snapshot.pause && workspace && <Button label={workspace.archived ? 'Workspace archived' : 'Open workspace'} variant="secondary" size="sm" isDisabled={workspace.archived || !workspace.conversationId} onClick={() => {
            if (!workspace.archived && workspace.conversationId) props.onOpenWorkspace(workspace.threadId, workspace.conversationId);
          }} />}
          {snapshot.run.resumedBy && resume.stage === 'idle' && <Button label="Open resumed run" variant="secondary" size="sm" onClick={() => props.onOpenRun(props.loopId, snapshot.run.resumedBy!)} />}
        </> : <>
          <LoopsHeader title="Run" />
          {loading ? <p role="status" className="text-[12px] text-muted-foreground">Loading Run...</p> : <div className="space-y-3"><p role="alert" className="text-[12px] text-destructive">{error ?? 'This Run is unavailable.'}</p><Button label="Try again" variant="secondary" size="sm" onClick={() => void refresh()} /></div>}
        </>}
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
    default: return phase === 'queued' || phase === 'preparing' ? 'Preparing the workspace.' : phase === 'running' ? 'Working in its own workspace.' : phase === 'needs_human' ? 'The agent needs your answer.' : 'Run finished.';
  }
}
