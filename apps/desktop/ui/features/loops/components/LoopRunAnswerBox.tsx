import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { TextArea } from '@astryxdesign/core/TextArea';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { PlayGlyph } from '../../../components/icons/index.js';
import type { LoopRunResumeState } from '../runtime/useLoopRunResume.js';

export function LoopRunAnswerBox({
  required,
  state,
}: {
  required: boolean;
  state: LoopRunResumeState;
}): React.JSX.Element {
  const inProgress = state.stage !== 'idle';
  return (
    <section className="space-y-3 rounded-card border border-border bg-card/60 p-4 shadow-inset-hairline [&_textarea]:resize-none">
      <TextArea
        id="loop-run-answer"
        label={required ? 'Your answer (required)' : 'Add context for the agent (optional)'}
        placeholder={required ? 'Write your response to continue this Run...' : 'Optional instructions or context for the resumed Run...'}
        rows={3}
        value={state.answer}
        onChange={state.setAnswer}
        isDisabled={state.answerLocked}
      />
      {state.error && <ErrorNotice title={state.error} />}
      {!inProgress && state.refusal && <p className="text-[12px] text-muted-foreground">{state.refusal}</p>}
      {state.problem && state.answer.trim() && <ErrorNotice title={state.problem} />}
      <div className="flex items-center justify-end pt-0.5">
        <Button
          label={state.stage === 'submitting' ? 'Resuming...' : 'Resume Run'}
          variant="primary"
          size="sm"
          icon={<Icon icon={PlayGlyph} size="xsm" color="inherit" />}
          isDisabled={state.busy || Boolean(state.problem) || Boolean(state.refusal) || state.stage === 'paused' || state.stage === 'complete'}
          onClick={() => void state.resume()}
        />
      </div>
    </section>
  );
}
