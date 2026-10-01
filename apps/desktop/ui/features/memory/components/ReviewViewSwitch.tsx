import { SettingsSegmented } from '../../settings/public.js';

export type ReviewView = 'suggested' | 'processing';

export interface ReviewViewSwitchProps {
  value: ReviewView;
  processingCount: number;
  onChange: (value: ReviewView) => void;
}

export function ReviewViewSwitch({
  value,
  processingCount,
  onChange,
}: ReviewViewSwitchProps): React.JSX.Element {
  return (
    <div className="inline-flex max-w-full self-start">
      <SettingsSegmented
        value={value}
        options={[
          { value: 'suggested', label: 'Suggested' },
          { value: 'processing', label: `Processing${processingCount ? ` ${processingCount}` : ''}` },
        ]}
        onChange={onChange}
        ariaLabel="Preview view"
      />
    </div>
  );
}
