import { Skeleton } from '@astryxdesign/core/Skeleton';

import { SettingsGroup } from '../../settings/primitives/public.js';

/** Stands in for the first read, so "unavailable" is never shown while loading. */
export function UsageSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading usage">
      <SettingsGroup title="Overview">
        <div className="grid grid-cols-2 gap-x-4 gap-y-4 px-3.5 py-3.5 sm:grid-cols-5">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="space-y-2">
              <Skeleton width={72} height={11} radius={1} index={index} />
              <Skeleton width={56} height={20} radius={1} index={index + 1} />
            </div>
          ))}
        </div>
      </SettingsGroup>
      <SettingsGroup title="Daily usage">
        <div className="px-3.5 py-4">
          <Skeleton width="100%" height={144} radius={1} index={2} />
        </div>
      </SettingsGroup>
    </div>
  );
}
