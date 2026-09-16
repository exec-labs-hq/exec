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
}

/** Application composition for the mutually exclusive feature-route regions. */
export function ConsoleRouteContent({
  loops,
  notifications,
  plans,
  memory,
}: ConsoleRouteContentProps): React.JSX.Element {
  return (
    <>
      <LoopsRouteScreen {...loops} />
      <NotificationsRouteScreen {...notifications} />
      <PlansRouteScreen {...plans} />
      <MemoryRouteScreen {...memory} />
    </>
  );
}
