import { Skeleton } from '@astryxdesign/core/Skeleton';

import { SettingsButton, SettingsGroup, SettingsRow } from '../primitives/public.js';
import { formatUsageTokens, UsageCostValue, type UsageOverview } from '../../usage/settings/public.js';

function projectDescription(harnesses: readonly string[], fallback?: string): string {
  if (fallback) return fallback;
  if (harnesses.length === 0) return 'No coding harness usage recorded in this period.';
  const names = harnesses.slice(0, 3).join(' · ');
  return harnesses.length > 3 ? `${names} +${harnesses.length - 3}` : names;
}

export function UsageSettingsProjects({
  headingId,
  loading,
  onProjectSelect,
  overview,
}: {
  headingId: string;
  loading: boolean;
  onProjectSelect?: (projectId: string) => void;
  overview: UsageOverview;
}): React.JSX.Element {
  return (
    <SettingsGroup title="Projects" note="Repository totals" labelledBy={`${headingId}-projects`}>
      {loading ? (
        <>
          {[140, 110, 160].map((width, index) => <SettingsRow key={index} title={<Skeleton width={width} height={14} radius={1} index={index} />} description={<Skeleton width={220} height={12} radius={1} index={index + 1} />} hint={<Skeleton width={90} height={11} radius={1} index={index + 2} />} control={<Skeleton width={48} height={14} radius={1} index={index + 3} />} />)}
        </>
      ) : overview.projects.length === 0 ? (
        <SettingsRow title="No project usage in this period." description="Recorded usage appears here after a coding harness reports it." />
      ) : overview.projects.map((project) => (
        <SettingsRow
          key={project.id}
          title={project.name}
          description={projectDescription(project.harnesses, project.description)}
          hint={`${formatUsageTokens(project.tokens.totalTokens)} processed tokens`}
          control={<><UsageCostValue cost={project.cost} />{onProjectSelect && <SettingsButton label="View" onClick={() => onProjectSelect(project.id)} variant="quiet" />}</>}
        />
      ))}
    </SettingsGroup>
  );
}
