import { Icon } from '@astryxdesign/core/Icon';

import { AgentGlyph, WarningGlyph } from '../../../components/icons/index.js';
import type { LoopRunPause } from '../model/run-page.js';
import { SECTION_LABEL } from './LoopSurfaceState.js';

export function LoopRunIssue({ pause }: { pause: LoopRunPause }): React.JSX.Element {
  return (
    <>
      <section className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
        <div className="flex items-center justify-between gap-3 bg-muted/20 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="flex text-act">
              <Icon icon={WarningGlyph} size="xsm" color="inherit" />
            </span>
            <h2 className={SECTION_LABEL}>What happened</h2>
          </div>
          <span className="text-[11.5px] text-muted-foreground">{pause.happened}</span>
        </div>
        <div className="px-4 py-3.5">
          <p className="break-words text-[13px] leading-relaxed text-foreground">
            {pause.issue}
          </p>
        </div>
        <div className="bg-muted/10 px-4 py-2.5 text-[12px] text-muted-foreground">
          {pause.next}
        </div>
      </section>

      {pause.question && (
        <section className="overflow-hidden rounded-card border border-border bg-card/70 shadow-inset-hairline divide-y divide-border">
          <div className="flex items-center gap-2 bg-muted/20 px-4 py-2.5">
            <span className="flex text-agent">
              <Icon icon={AgentGlyph} size="xsm" color="inherit" />
            </span>
            <h2 className={SECTION_LABEL}>The agent asked</h2>
          </div>
          <p className="whitespace-pre-wrap break-words px-4 py-3.5 text-[13px] leading-relaxed text-foreground">
            {pause.question}
          </p>
        </section>
      )}
    </>
  );
}
