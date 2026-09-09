import { useId } from 'react';
import type {
  UsageCost,
  UsageDailyPoint,
  UsageMetric,
  UsageProject,
  UsageTokenTotals,
} from './usage-model.js';

/** A token count that stays legible in a dense summary without losing its unit. */
export function formatUsageTokens(value: number): string {
  const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (safeValue >= 1_000_000) return `${formatCompact(safeValue / 1_000_000)}M`;
  if (safeValue >= 1_000) return `${formatCompact(safeValue / 1_000)}K`;
  return new Intl.NumberFormat().format(Math.round(safeValue));
}

function formatCompact(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: value >= 100 ? 0 : 1 }).format(value);
}

/** The visible amount deliberately leaves unknown cost as words, never as zero. */
export function formatUsageCost(cost: UsageCost): string {
  if (cost.state === 'unavailable' || cost.amount == null || !Number.isFinite(cost.amount)) return 'Cost unavailable';

  try {
    const formatted = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: cost.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.max(0, cost.amount));
    return cost.state === 'estimated' || cost.state === 'partial' ? `~${formatted}` : formatted;
  } catch {
    // A malformed provider currency must not prevent the rest of the usage
    // surface from rendering. The provider identifier remains visible.
    const fallback = `${Math.max(0, cost.amount).toFixed(2)} ${cost.currency}`;
    return cost.state === 'estimated' || cost.state === 'partial' ? `~${fallback}` : fallback;
  }
}

export function usageCostStateLabel(cost: UsageCost): string {
  switch (cost.state) {
    case 'reported': return 'Reported cost';
    case 'estimated': return 'Estimated cost';
    case 'partial': return 'Partial cost';
    case 'unavailable': return 'Tokens recorded';
  }
}

/** One sentence of provenance, kept next to the number rather than hidden in a tooltip. */
export function usageCostDescription(cost: UsageCost): string {
  if (cost.detail) return cost.detail;
  switch (cost.state) {
    case 'reported': return 'Reported by a connected billing source.';
    case 'estimated': return 'Estimated from recorded tokens and model pricing.';
    case 'partial': return 'Available for some sources. Other recorded usage cannot be priced yet.';
    case 'unavailable': return 'Tokens are recorded, but this source has no reliable cost data.';
  }
}

/** The quiet compact value used in project rows and the larger overview total. */
export function UsageCostValue({
  cost,
  prominent = false,
  className = '',
}: {
  cost: UsageCost;
  prominent?: boolean;
  className?: string;
}): React.JSX.Element {
  const unavailable = cost.amount == null || cost.state === 'unavailable';
  return (
    <span
      className={`${prominent ? 'type-display font-semibold' : 'type-caption font-medium'} tabular-nums ${unavailable ? 'text-muted-foreground' : 'text-foreground'} ${className}`}
      aria-label={`${usageCostStateLabel(cost)}: ${formatUsageCost(cost)}`}
    >
      {formatUsageCost(cost)}
    </span>
  );
}

interface UsageMetricTileData {
  label: string;
  value: string;
  description?: string;
}

function tokenMetricTiles(tokens: UsageTokenTotals): UsageMetricTileData[] {
  const tiles: UsageMetricTileData[] = [
    { label: 'Input', value: formatUsageTokens(tokens.inputTokens), description: 'tokens' },
    { label: 'Output', value: formatUsageTokens(tokens.outputTokens), description: 'tokens' },
  ];
  if (tokens.cacheReadTokens != null) {
    tiles.push({ label: 'Cache read', value: formatUsageTokens(tokens.cacheReadTokens), description: 'tokens' });
  }
  if (tokens.cacheWriteTokens != null) {
    tiles.push({ label: 'Cache write', value: formatUsageTokens(tokens.cacheWriteTokens), description: 'tokens' });
  }
  if (tokens.reasoningTokens != null) {
    tiles.push({ label: 'Reasoning', value: formatUsageTokens(tokens.reasoningTokens), description: 'tokens' });
  }
  return tiles;
}

/**
 * A compact metric strip. It makes the total immediately scannable while the
 * optional cache fields appear only where a source genuinely provided them.
 */
export function UsageMetricTiles({ tokens }: { tokens: UsageTokenTotals }): React.JSX.Element {
  const tiles = tokenMetricTiles(tokens);
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-3 border-y border-border py-2.5 sm:grid-cols-5" aria-label="Token usage summary">
      {tiles.map((tile) => (
        <div key={tile.label} className="min-w-0">
          <p className="type-hint normal-case tracking-normal text-muted-foreground">{tile.label}</p>
          <p className="mt-1 type-caption font-medium tabular-nums text-foreground">
            {tile.value} <span className="type-micro font-normal text-muted-foreground">{tile.description}</span>
          </p>
        </div>
      ))}
    </div>
  );
}

/** The small, intentionally non-interactive daily chart used in the modal and Settings. */
export function UsageDailyChart({
  points,
  metric,
}: {
  points: readonly UsageDailyPoint[];
  metric: UsageMetric;
}): React.JSX.Element {
  const captionId = useId();
  const chartPoints = points.map((point) => ({
    ...point,
    value: metric === 'tokens'
      ? Math.max(0, point.tokens)
      : point.cost.state === 'unavailable' || point.cost.amount == null
        ? null
        : Math.max(0, point.cost.amount),
  }));
  const knownPoints = chartPoints.filter((point): point is typeof point & { value: number } => point.value != null);
  const maximum = Math.max(...knownPoints.map((point) => point.value), 0);

  if (knownPoints.length === 0 || maximum === 0) {
    return (
      <div className="py-4">
        <p className="type-caption font-medium text-foreground">No {metric === 'cost' ? 'cost' : 'token'} activity in this period.</p>
        <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
          {metric === 'cost'
            ? 'Switch to tokens to review activity from sources without pricing data.'
            : 'Usage appears here once a coding harness reports token activity.'}
        </p>
      </div>
    );
  }

  return (
    <figure className="py-2.5" aria-labelledby={captionId}>
      <div className="flex h-16 items-end gap-1.5 border-b border-border pb-px" role="img" aria-label={`Daily ${metric} usage`}>
        {chartPoints.map((point) => {
          const height = point.value == null || point.value === 0
            ? 0
            : Math.max(3, Math.round((point.value / maximum) * 100));
          const label = metric === 'tokens' ? formatUsageTokens(point.tokens) : formatUsageCost(point.cost);
          return (
            <div
              key={point.label}
              className="group/bar flex h-full min-w-0 flex-1 items-end justify-center"
              title={`${point.label}: ${label}`}
            >
              {/* A capped width keeps a seven-day window from rendering as
                  slabs, so the same component reads correctly at 7 and 90 days. */}
              <div
                className={
                  'w-full max-w-[22px] rounded-t-compact-control bg-primary/80 '
                  + 'transition-[height,background-color] duration-(--duration-medium) group-hover/bar:bg-primary '
                  + (point.value == null ? 'opacity-20' : '')
                }
                style={{ height: `${height}%` }}
                aria-hidden="true"
              />
            </div>
          );
        })}
      </div>
      <figcaption id={captionId} className="mt-2 flex justify-between type-micro text-muted-foreground">
        <span>{chartPoints[0]?.label}</span>
        <span>Daily {metric === 'cost' ? 'cost' : 'tokens'}</span>
        <span>{chartPoints.at(-1)?.label}</span>
      </figcaption>
    </figure>
  );
}

function harnessSummary(harnesses: readonly string[]): string {
  if (harnesses.length === 0) return 'No harness data';
  const visible = harnesses.slice(0, 3).join(' · ');
  return harnesses.length > 3 ? `${visible} +${harnesses.length - 3}` : visible;
}

/** One column grammar for the header and every row, so the two never drift. */
const ROW_GRID = 'grid grid-cols-[minmax(0,1fr)_72px_104px] gap-3 px-2';

function ProjectRow({
  project,
  onSelect,
}: {
  project: UsageProject;
  onSelect?: (projectId: string) => void;
}): React.JSX.Element {
  const content = (
    <>
      <div className="min-w-0">
        <p className="truncate type-caption font-medium text-foreground">{project.name}</p>
        <p className="mt-0.5 truncate type-micro text-muted-foreground" title={project.description ?? harnessSummary(project.harnesses)}>
          {project.description ?? harnessSummary(project.harnesses)}
        </p>
      </div>
      <span className="shrink-0 text-right type-caption tabular-nums text-muted-foreground">{formatUsageTokens(project.tokens.totalTokens)}</span>
      <UsageCostValue cost={project.cost} className="shrink-0 text-right" />
    </>
  );

  // The row is inset from the surrounding text column, so a hover reads as a
  // rounded selection with air around it rather than a band across the modal.
  const className = ROW_GRID + ' items-center py-2 text-left '
    + (onSelect
      ? 'w-full rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted '
        + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
      : '');

  if (onSelect) {
    return <button type="button" onClick={() => onSelect(project.id)} className={className}>{content}</button>;
  }
  return <div className={className}>{content}</div>;
}

/** A dense, project-only breakdown. No worktree identities are rendered here. */
export function UsageProjectList({
  projects,
  onProjectSelect,
  emptyCopy = 'No project usage in this period.',
  entityLabel = 'Project',
}: {
  projects: readonly UsageProject[];
  onProjectSelect?: (projectId: string) => void;
  emptyCopy?: string;
  /** A project detail view uses the identical density for its harness rows. */
  entityLabel?: 'Project' | 'Harness';
}): React.JSX.Element {
  if (projects.length === 0) {
    return <div className="px-2 py-3 type-caption text-muted-foreground">{emptyCopy}</div>;
  }

  return (
    <div role="list" aria-label={`Usage by ${entityLabel.toLowerCase()}`}>
      <div className={`${ROW_GRID} pb-1.5 type-hint normal-case tracking-normal text-muted-foreground`}>
        <span>{entityLabel}</span>
        <span className="text-right">Tokens</span>
        <span className="text-right">Cost</span>
      </div>
      {projects.map((project) => (
        <ProjectRow key={project.id} project={project} onSelect={onProjectSelect} />
      ))}
    </div>
  );
}
