import type { LoopRunPause } from '../model/run-page.js';
import { Panel } from './LoopSurfaceCards.js';

export function LoopRunIssue({ pause }: { pause: LoopRunPause }): React.JSX.Element {
  return (
    <>
      <Panel title="What happened">
        <div className="space-y-2 px-3.5 py-3 text-[12.5px] leading-relaxed text-foreground">
          <p>{pause.happened}</p>
          <p className="break-words"><span className="font-medium">Issue: </span>{pause.issue}</p>
          <p className="text-muted-foreground">{pause.next}</p>
        </div>
      </Panel>
      {pause.question && <Panel title="The agent asked"><p className="whitespace-pre-wrap break-words px-3.5 py-3 text-[13px] leading-relaxed text-foreground">{pause.question}</p></Panel>}
    </>
  );
}
