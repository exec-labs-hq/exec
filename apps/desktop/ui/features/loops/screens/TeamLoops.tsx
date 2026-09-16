/** Read-only Loops published by teammates' computers in the active workspace. */
import { Icon } from '@astryxdesign/core/Icon';
import { useCallback, useEffect, useState } from 'react';

import { ChevronRightGlyph } from '../../../components/icons/index.js';
import { LoopsGridSkeleton } from '../../../components/skeletons/index.js';
import { cloudLoopList } from '../api.js';
import type { TeamLoop } from '../model/contracts.js';
import { remoteTeamLoops } from '../model/team-loops.js';
import { TeamLoopDetail } from './TeamLoopDetail.js';
import { RetryTeamLoopsButton, TeamLoopNotice } from './TeamLoopNotice.js';
import { formatTeamMoment, TeamDot, teamRunStatusMeta, TeamStatePill } from './team-loop-presentation.js';

export function TeamLoops({
  organizationId,
  localLoopIds,
}: {
  organizationId: string | null;
  /** Local Loops retain their action-capable index instead of a duplicate row. */
  localLoopIds: ReadonlySet<string>;
}): React.JSX.Element {
  const [loops, setLoops] = useState<TeamLoop[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<TeamLoop | null>(null);

  const load = useCallback(async () => {
    if (!organizationId) return;
    setFailed(false);
    try {
      const page = await cloudLoopList(organizationId);
      setLoops(page.loops ?? []);
    } catch {
      setFailed(true);
    }
  }, [organizationId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!organizationId) {
    return <TeamLoopNotice title="No workspace selected." detail="Choose a workspace to see the Loops your team runs." />;
  }
  if (failed) {
    return (
      <TeamLoopNotice
        title="Your team's Loops could not be loaded."
        detail="They live with your workspace, so this needs a connection."
        action={<RetryTeamLoopsButton onRetry={() => void load()} />}
      />
    );
  }
  if (loops === null) return <LoopsGridSkeleton />;

  const rows = remoteTeamLoops(loops, localLoopIds);
  if (rows.length === 0) {
    return (
      <TeamLoopNotice
        title="No Loops from your team yet."
        detail="Loops other people run appear here once their computer has published them."
      />
    );
  }
  if (selected) return <TeamLoopDetail loop={selected} onBack={() => setSelected(null)} />;

  return (
    <div className="overflow-hidden rounded-card border border-border">
      <ul>
        {rows.map((loop) => (
          <li key={loop.id}>
            <button
              type="button"
              aria-label={`${loop.name}, read only`}
              className="group flex w-full items-center gap-3 border-b border-border px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) last:border-b-0 hover:bg-muted focus-visible:bg-muted"
              onClick={() => setSelected(loop)}
            >
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-[13px] text-foreground">{loop.name}</span>
                  {loop.latestRun && <TeamStatePill {...teamRunStatusMeta(loop.latestRun.status)} />}
                </span>
                <span className="mt-0.5 flex min-w-0 items-center text-[11.5px] text-muted-foreground">
                  <span className="truncate">{loop.projectName}</span>
                  <TeamDot />
                  <span className="truncate">Runs on a teammate’s computer</span>
                </span>
              </span>
              <span className="hidden shrink-0 text-[11.5px] text-muted-foreground sm:block">
                {loop.latestRun ? `Last heard ${formatTeamMoment(Date.parse(loop.latestRun.projectedAt))}` : 'No Runs yet'}
              </span>
              <span className="shrink-0 text-muted-foreground opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100">
                <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
