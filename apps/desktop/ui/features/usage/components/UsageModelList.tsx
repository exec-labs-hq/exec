import type { UsageModelSummary } from '../model/view.js';
import { formatUsageTokens } from '../lib/formatters.js';
import { UsageCostValue } from './UsageCostValue.js';
import { UsageHarnessListSkeleton } from './UsageHarnessList.js';

const ROW_GRID = 'grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] items-center gap-3 px-2.5 py-2';

export function UsageModelList({
  models,
  emptyCopy = 'No model usage in this period.',
  loading = false,
}: {
  models?: readonly UsageModelSummary[];
  emptyCopy?: string;
  loading?: boolean;
}): React.JSX.Element {
  if (loading) return <UsageHarnessListSkeleton />;
  if (!models || models.length === 0) return <div className="px-2 py-3 type-caption text-muted-foreground">{emptyCopy}</div>;
  return (
    <div role="list" aria-label="Usage by model">
      <div className="grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] gap-3 px-2.5 pb-1.5 type-hint normal-case tracking-normal text-muted-foreground"><span>Model</span><span className="text-right">Sessions</span><span className="text-right">Tokens</span><span className="text-right">Cost</span></div>
      {models.map((model) => (
        <div key={model.id} className={`${ROW_GRID} rounded-sm transition-colors duration-(--duration-fast)`}>
          <div className="min-w-0 pr-2">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-primary/70" />
              <p className="truncate type-caption font-medium text-foreground" title={model.name}>{model.name}</p>
              <span className="type-micro tabular-nums text-muted-foreground">{model.sharePercentage}%</span>
            </div>
            <p className="mt-0.5 truncate type-micro text-muted-foreground">{model.harnesses.length > 0 ? model.harnesses.join(' · ') : 'Direct'}</p>
          </div>
          <span className="shrink-0 text-right type-caption tabular-nums text-muted-foreground">{model.sessionsWithUsage}</span>
          <div className="shrink-0 text-right">
            <span className="type-caption tabular-nums text-foreground font-medium">{formatUsageTokens(model.tokens.totalTokens)}</span>
            {(model.tokens.inputTokens > 0 || model.tokens.outputTokens > 0) && (
              <p className="type-micro text-muted-foreground tabular-nums">{formatUsageTokens(model.tokens.inputTokens)} in · {formatUsageTokens(model.tokens.outputTokens)} out</p>
            )}
          </div>
          <UsageCostValue cost={model.cost} className="shrink-0 text-right font-medium" />
        </div>
      ))}
    </div>
  );
}
