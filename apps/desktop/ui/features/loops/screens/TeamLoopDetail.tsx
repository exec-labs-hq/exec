import { Button } from '@astryxdesign/core/Button';

import type { TeamLoop } from '../model/contracts.js';
import {
  formatTeamMoment,
  TeamDot,
  TeamFact,
  teamRunStatusMeta,
  TeamStatePill,
  teamTriggerLabel,
} from './team-loop-presentation.js';

export function TeamLoopDetail({
  loop,
  onBack,
}: {
  loop: TeamLoop;
  onBack: () => void;
}): React.JSX.Element {
  return (
    <div>
      <div className="space-y-3">
        <div>
          <Button label="Back to team Loops" variant="secondary" size="sm" onClick={onBack} />
        </div>

        <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
          <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-foreground">{loop.name}</h2>
          <p className="mt-0.5 flex items-center text-[11.5px] text-muted-foreground">
            <span className="truncate">{loop.projectName}</span>
            <TeamDot />
            <span>Runs on a teammate’s computer</span>
          </p>
          <p className="mt-3 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">
            {loop.objective}
          </p>
        </section>

        <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
          <p className="text-[10px] uppercase tracking-[0.06em] text-muted-foreground">Latest Run</p>
          {loop.latestRun ? (
            <div className="mt-2 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <TeamFact label="State">
                <TeamStatePill {...teamRunStatusMeta(loop.latestRun.status)} />
              </TeamFact>
              <TeamFact label="Trigger">{teamTriggerLabel(loop.latestRun.triggerKind)}</TeamFact>
              <TeamFact label="Last heard">
                {formatTeamMoment(Date.parse(loop.latestRun.projectedAt))}
              </TeamFact>
            </div>
          ) : (
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">No Runs yet.</p>
          )}
        </section>

        <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
          <p className="text-[12.5px] text-foreground">Reports live in the Project.</p>
          <p className="mt-1 text-[11.5px] text-muted-foreground">
            Each Run writes its report into this Project under .exec/loops. Pull the latest main branch to read them here.
          </p>
          <p className="mt-3 border-t border-border pt-3 text-[11.5px] text-muted-foreground">
            This Loop runs on a teammate&apos;s computer, so it cannot be started, paused, or canceled from here.
          </p>
        </section>
      </div>
    </div>
  );
}
