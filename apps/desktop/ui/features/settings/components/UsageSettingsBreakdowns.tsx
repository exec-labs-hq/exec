import { SettingsGroup, SettingsSegmented } from '../primitives/public.js';
import {
  METRIC_OPTIONS,
  UsageCoverageList,
  UsageDailyChart,
  UsageHarnessList,
  UsageModelList,
  type UsageMetric,
  type UsageOverview,
} from '../../usage/settings/public.js';

export function UsageSettingsBreakdowns({
  headingId,
  loading,
  metric,
  onMetricChange,
  overview,
}: {
  headingId: string;
  loading: boolean;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
  overview: UsageOverview;
}): React.JSX.Element {
  return (
    <>
      <SettingsGroup
        title="Daily usage"
        note={metric === 'cost' ? 'Cost by day' : 'Tokens by day'}
        labelledBy={`${headingId}-daily`}
        action={<SettingsSegmented value={metric} options={METRIC_OPTIONS} onChange={onMetricChange} ariaLabel="Daily usage metric" />}
      >
        <div className="px-4 py-2"><UsageDailyChart points={overview.daily} metric={metric} harnesses={overview.harnesses} height={160} loading={loading} /></div>
      </SettingsGroup>
      <SettingsGroup title="Coding harnesses" note="Active agent harnesses and token distribution" labelledBy={`${headingId}-harnesses`}>
        <div className="px-2 py-1"><UsageHarnessList harnesses={overview.harnesses} metric={metric} emptyCopy="No coding harness usage recorded in this period." loading={loading} /></div>
      </SettingsGroup>
      <SettingsGroup title="Agent coverage" note="Enabled agents checked for local history" labelledBy={`${headingId}-coverage`}>
        <div className="px-2 py-1"><UsageCoverageList sources={overview.sources} loading={loading} /></div>
      </SettingsGroup>
      <SettingsGroup title="Models" note="AI model token breakdown and reported cost" labelledBy={`${headingId}-models`}>
        <div className="px-2 py-1"><UsageModelList models={overview.models} emptyCopy="No model usage recorded in this period." loading={loading} /></div>
      </SettingsGroup>
    </>
  );
}
