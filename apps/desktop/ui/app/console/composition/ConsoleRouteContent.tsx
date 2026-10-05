import {
  LoopsRouteScreen,
  type LoopsRouteScreenProps,
} from '../../../features/loops/public.js';
import {
  NotificationsRouteScreen,
  type NotificationsRouteScreenProps,
} from '../../../features/notifications/public.js';
import {
  PlansRouteScreen,
  type PlansRouteScreenProps,
} from '../../../features/plans/public.js';
import {
  MemoryRouteScreen,
  type MemoryRouteScreenProps,
} from '../../../features/memory/public.js';

export interface ConsoleRouteContentProps {
  loops: LoopsRouteScreenProps;
  notifications: NotificationsRouteScreenProps;
  plans: PlansRouteScreenProps;
  memory: MemoryRouteScreenProps;
  placeholder?: {
    visible: boolean;
    render: () => React.ReactNode;
  };
}

/** Application composition for the mutually exclusive feature-route regions. */
export function ConsoleRouteContent({
  loops,
  notifications,
  plans,
  memory,
  placeholder,
}: ConsoleRouteContentProps): React.JSX.Element {
  return (
    <>
      <LoopsRouteScreen {...loops} />
      <NotificationsRouteScreen {...notifications} />
      <PlansRouteScreen {...plans} />
      <MemoryRouteScreen {...memory} />
      {placeholder?.visible ? (
        <div hidden={!placeholder?.visible} className="px-6 py-4">
          {placeholder.render()}
        </div>
      ) : null}
    </>
  );
}
