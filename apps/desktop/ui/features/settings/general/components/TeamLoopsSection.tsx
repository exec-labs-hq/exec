import { useCallback, useEffect, useState } from 'react';

import { SettingsButton, SettingsEmpty, SettingsError, SettingsGroup, SettingsRow, SettingsStatus, type SettingsStatusTone } from '../../primitives/public.js';
import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import type { RunStatus } from '../../../loops/model/loop-types.js';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { cloudLoopList, runStatusMeta } from '../../../loops/public.js';

interface TeamRun {
  id: string;
  loopId: string;
  triggerKind: 'goal_initial' | 'schedule' | 'run_now';
  status: RunStatus;
  reasonCode?: string | null;
  projectedAt: string;
}

interface TeamLoopItem {
  id: string;
  name: string;
  objective: string;
  type: 'goal' | 'scheduled';
  state: 'enabled' | 'paused';
  ownerUserId: string;
  projectName: string;
  maxRunSeconds: number;
  latestRun?: TeamRun | null;
}

function formatLastHeard(iso: string | null | undefined): string {
  if (!iso) return 'No runs yet';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 'No runs yet';
  const at = new Date(ms);
  const now = new Date();
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const startOfDay = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (diffDays === 0) return `Last heard today, ${time}`;
  if (diffDays === 1) return `Last heard yesterday, ${time}`;
  return `Last heard ${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

function loopStatusTone(status: RunStatus): SettingsStatusTone {
  const meta = runStatusMeta(status);
  switch (meta.variant) {
    case 'success': return 'success';
    case 'accent':
    case 'warning': return 'attention';
    case 'error': return 'danger';
    default: return 'neutral';
  }
}

/** Loops running across teammates' computers in this workspace. */
export function TeamLoopsSection({ organizationId }: { organizationId: string }): React.JSX.Element {
  const [loops, setLoops] = useState<TeamLoopItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      const page = (await cloudLoopList(organizationId)) as { loops?: TeamLoopItem[] };
      setLoops(page.loops ?? []);
    } catch {
      setFailed(true);
    }
  }, [organizationId]);
  useEffect(() => { void load(); }, [load]);

  return (
    <SettingsGroup title="Team loops" note="Runs on teammates' computers" labelledBy="workspace-loops-heading">
      {failed && (
        <div className="px-3.5 py-3">
          <SettingsError message="Could not load your team's Loops." />
          <div className="mt-2"><SettingsButton label="Try again" variant="secondary" onClick={() => void load()} /></div>
        </div>
      )}
      {!failed && loops === null && <SettingsRowSkeleton count={2} hasAvatar={false} />}
      {!failed && loops !== null && loops.length === 0 && <SettingsEmpty title="No Loops from your team yet." description="Loops run by teammates appear here once their computer has published them." />}
      {!failed && loops !== null && loops.map((loop) => {
        const isExpanded = expandedId === loop.id;
        const statusMeta = loop.latestRun ? runStatusMeta(loop.latestRun.status) : null;
        return (
          <SettingsRow
            key={loop.id}
            title={loop.name}
            description={`${loop.projectName} · ${loop.latestRun ? formatLastHeard(loop.latestRun.projectedAt) : 'No runs yet'}`}
            control={(
              <>
                {statusMeta && <SettingsStatus label={statusMeta.label} tone={loopStatusTone(loop.latestRun!.status)} />}
                <SettingsButton label={isExpanded ? 'Hide' : 'Details'} variant="quiet" icon={isExpanded ? ChevronDownGlyph : ChevronRightGlyph} onClick={() => setExpandedId(isExpanded ? null : loop.id)} />
              </>
            )}
          >
            {isExpanded && (
              <div className="rounded-sm border border-border/70 bg-card/40 p-3 space-y-2 text-[12px]">
                <p className="whitespace-pre-wrap text-foreground">{loop.objective}</p>
                <div className="pt-2 border-t border-border/40 text-[11px] text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
                  <span>Trigger: {loop.type === 'scheduled' ? 'Schedule' : 'Goal'}</span>
                  <span>Reports: .exec/loops</span>
                  <span>Read only (runs on a teammate's computer)</span>
                </div>
              </div>
            )}
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}
