import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { OpenRefGlyph } from '../../../components/icons/index.js';
import type { LoopRunResumeState } from '../runtime/useLoopRunResume.js';
import { LoopRunTimeline } from './LoopRunTimeline.js';

export function LoopRunProgress({ state }: { state: LoopRunResumeState }): React.JSX.Element | null {
  if (state.stage === 'idle' || state.stage === 'submitting') return null;
  const paused = state.stage === 'paused';
  const complete = state.stage === 'complete';
  return (
    <section aria-label="Resume progress" className="space-y-3 rounded-card border border-border bg-card/60 p-4 shadow-inset-hairline">
      <p role="status" className="text-[13px] font-medium text-foreground">
        {paused
          ? state.nextSnapshot?.pause?.title ?? 'This Run paused again.'
          : complete
            ? 'The resumed Run finished.'
            : state.stage === 'still_starting'
              ? 'Still starting. You can leave this page. Your answer is kept.'
              : 'Resuming: preparing the agent'}
      </p>
      {paused && state.nextSnapshot?.pause && (
        <p className="break-words text-[12px] text-muted-foreground">{state.nextSnapshot.pause.issue}</p>
      )}
      {state.nextSnapshot && <LoopRunTimeline events={state.nextSnapshot.events} defaultOpen />}
      {state.progressError && (
        <ErrorNotice
          title={state.progressError}
          action={{ label: 'Try again', onClick: () => state.retryProgress() }}
        />
      )}
      {(paused || complete) && (
        <Button
          label="Open run"
          variant="secondary"
          size="sm"
          icon={<Icon icon={OpenRefGlyph} size="xsm" color="inherit" />}
          onClick={state.onOpenResumedRun}
        />
      )}
      {state.stage === 'still_starting' && state.canOpenWorkspace && (
        <Button
          label="Open workspace"
          variant="primary"
          size="sm"
          icon={<Icon icon={OpenRefGlyph} size="xsm" color="inherit" />}
          onClick={state.onOpenBoundWorkspace}
        />
      )}
    </section>
  );
}
