import { TextArea } from '@astryxdesign/core/TextArea';
import { Button } from '@astryxdesign/core/Button';
import type { LoopRunResumeState } from '../runtime/useLoopRunResume.js';

export function LoopRunAnswerBox({ required, state }: { required: boolean; state: LoopRunResumeState }): React.JSX.Element {
  const inProgress = state.stage !== 'idle';
  return (
    <section className="space-y-3">
      <TextArea id="loop-run-answer" label={required ? 'Your answer (required)' : 'Add context for the agent (optional)'} rows={4} value={state.answer} onChange={state.setAnswer} isDisabled={state.answerLocked} />
      {state.error && <p role="alert" className="text-[12px] text-destructive">{state.error}</p>}
      {!inProgress && state.refusal && <p className="text-[12px] text-muted-foreground">{state.refusal}</p>}
      {state.problem && state.answer.trim() && <p className="text-[12px] text-destructive">{state.problem}</p>}
      <div className="flex justify-end">
        <Button label={state.stage === 'submitting' ? 'Resuming...' : 'Resume Run'} variant="primary" size="sm" isDisabled={state.busy || Boolean(state.problem) || Boolean(state.refusal) || state.stage === 'paused' || state.stage === 'complete'} onClick={() => void state.resume()} />
      </div>
    </section>
  );
}
