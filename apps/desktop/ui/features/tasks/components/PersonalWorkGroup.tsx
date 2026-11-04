import { useState } from 'react';
import { SemanticToken } from '../../../components/SemanticToken.js';
import { AgentQuestions, orchestrationStopPreview, orchestrationStopScope, useOpenQuestions, type RunView } from '../../orchestration/public.js';
import { personalWorkCopy } from '../model/personal-work-copy.js';

/** Spike instrumentation uses native worker state while the conversation stays available. */
export function PersonalWorkGroup({ run }: { run: RunView | null }): React.JSX.Element | null {
  if (!run?.workers.some(worker => worker.parentWorkerId !== null)) return null;
  return <PersonalWorkers key={run.runId} run={run} />;
}

function PersonalWorkers({ run }: { run: RunView }): React.JSX.Element {
  const [failure, setFailure] = useState<string | null>(null);
  const questions = useOpenQuestions(run);
  const workers = run.workers.filter((worker) => worker.parentWorkerId !== null);
  const stopWorker = async (workerId: string) => {
    setFailure(null);
    try {
      const preview = await orchestrationStopPreview(workerId);
      await orchestrationStopScope(preview.workerId, preview.treeVersion);
    } catch {
      setFailure('Could not stop this work. Try again.');
    }
  };
  return (
    <section aria-label="Work" className="rounded-card border border-border bg-card px-3 py-2">
      {workers.map((worker) => (
        <div key={worker.id}>
        <div className="flex min-w-0 items-center gap-2 py-1">
          <span className="min-w-0 flex-1 break-words type-caption">{worker.title}</span>
          <SemanticToken label={personalWorkCopy(worker)} tone={worker.liveness === 'failed' ? 'danger' : worker.liveness === 'needs_parent' ? 'warning' : 'neutral'} />
          {!['stopped', 'failed', 'stopping'].includes(worker.liveness)
            && (worker.liveness !== 'ready' || (worker.openQuestions ?? 0) > 0) && (
            <button type="button" className="rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => { void stopWorker(worker.id); }}
              aria-label={`Stop ${worker.title}`}>Stop</button>
          )}
        </div>
        {questions.byWorkerId.has(worker.id) && <AgentQuestions
          questions={questions.byWorkerId.get(worker.id)!} insetPx={0} onAnswer={questions.answer} />}
        </div>
      ))}
      {run.wakesPausedAtMs != null && <p role="status" aria-label="Work updates" className="type-caption text-muted-foreground">
        Work updates are paused. Send a message to continue.
      </p>}
      {failure && <p role="alert" className="type-caption text-destructive">{failure}</p>}
    </section>
  );
}
