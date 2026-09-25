import {
  LoopsRouteScreen,
  type LoopsRouteScreenProps,
} from '../../../features/loops/public.js';
import {
  NotificationsRouteScreen,
  type NotificationsRouteScreenProps,
} from '../../../features/notifications/public.js';
import {
  GoalsRouteScreen,
  type GoalsRouteScreenProps,
} from '../../../features/goals/public.js';

export interface ConsoleRouteContentProps {
  loops: LoopsRouteScreenProps;
  notifications: NotificationsRouteScreenProps;
  goals: GoalsRouteScreenProps;
  placeholder?: {
    visible: boolean;
    render: () => React.ReactNode;
  };
}

/** Application composition for the mutually exclusive feature-route regions. */
export function ConsoleRouteContent({
  loops,
  notifications,
  goals,
  placeholder,
}: ConsoleRouteContentProps): React.JSX.Element {
  return (
    <>
      <LoopsRouteScreen {...loops} />
      <NotificationsRouteScreen {...notifications} />
      <GoalsRouteScreen {...goals} />
      {placeholder?.visible ? (
        <div hidden={!placeholder?.visible} className="px-6 py-4">
          {placeholder.render()}
        </div>
      ) : null}
    </>
  );
}
