import { UsageGlyph } from '../../../components/icons/index.js';
import { SettingsHeader, SettingsSegmented } from '../primitives/public.js';
import { PERIOD_OPTIONS, type UsagePeriod } from '../../usage/settings/public.js';

export function UsageSettingsHeader({
  period,
  onPeriodChange,
}: {
  period: UsagePeriod;
  onPeriodChange: (period: UsagePeriod) => void;
}): React.JSX.Element {
  return (
    <SettingsHeader
      id="settings-section-heading"
      title="Usage"
      description="Costs and recorded tokens across your projects."
      icon={UsageGlyph}
      actions={<SettingsSegmented value={period} options={PERIOD_OPTIONS} onChange={onPeriodChange} ariaLabel="Usage period" />}
    />
  );
}
