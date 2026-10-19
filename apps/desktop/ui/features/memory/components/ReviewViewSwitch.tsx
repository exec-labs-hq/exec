import { SettingsSegmented } from '../../settings/public.js';

export type ReviewView = 'suggested' | 'processing';

export interface ReviewViewSwitchProps {
  value: ReviewView;
  onChange: (value: ReviewView) => void;
}

export function ReviewViewSwitch({
  value,
  onChange,
}: ReviewViewSwitchProps): React.JSX.Element {
  return (
    <div className="inline-flex max-w-full self-start">
      <SettingsSegmented
        value={value}
        options={[
          { value: 'suggested', label: 'Suggested' },
          { value: 'processing', label: 'Processing' },
        ]}
        onChange={onChange}
        ariaLabel="Preview view"
      />
    </div>
  );
}
