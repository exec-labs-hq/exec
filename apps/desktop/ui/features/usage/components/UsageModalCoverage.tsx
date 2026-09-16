import { SettingsButton } from '../../settings/primitives/public.js';
import type { UsageOverview } from '../model/view.js';
import { UsageCoverageList } from './UsageCoverageList.js';

export function UsageModalCoverage({
  headingId,
  loading,
  overview,
  showAll,
  onToggleShowAll,
}: {
  headingId: string;
  loading: boolean;
  overview: UsageOverview;
  showAll: boolean;
  onToggleShowAll: () => void;
}): React.JSX.Element {
  const sourceCount = overview.sources?.length ?? 0;
  return (
    <section className="border-t border-border pt-3.5" aria-labelledby={`${headingId}-coverage`}>
      <div className="flex items-center justify-between gap-3 px-1">
        <div>
          <h2 id={`${headingId}-coverage`} className="type-caption font-medium text-foreground">Agent coverage</h2>
          <p className="type-micro text-muted-foreground">Enabled coding agents checked for local history</p>
        </div>
        {!loading && <span className="type-micro tabular-nums text-muted-foreground">{sourceCount} {sourceCount === 1 ? 'agent' : 'agents'}</span>}
      </div>
      <div className="mt-2 rounded-card border border-border bg-muted/20 px-2 py-1.5">
        <UsageCoverageList sources={showAll ? overview.sources : overview.sources?.slice(0, 4)} loading={loading} />
        {!loading && sourceCount > 4 && (
          <div className="border-t border-border/40 px-2 pt-1.5 pb-0.5">
            <SettingsButton label={showAll ? 'Show fewer agents' : `Show all ${sourceCount} agents`} onClick={onToggleShowAll} variant="quiet" />
          </div>
        )}
      </div>
    </section>
  );
}
