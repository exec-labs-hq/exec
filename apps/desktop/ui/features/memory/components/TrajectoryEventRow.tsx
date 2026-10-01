import { StoryRoleTag } from './StoryRoleTag.js';
import {
  TrajectoryEventContent,
  type TrajectoryEventContentProps,
} from './TrajectoryEventContent.js';

export type TrajectoryEventRowProps = Omit<TrajectoryEventContentProps, 'headerAddon'>;

export function TrajectoryEventRow({ event, ...props }: TrajectoryEventRowProps): React.JSX.Element {
  return (
    <TrajectoryEventContent
      event={event}
      {...props}
      headerAddon={<StoryRoleTag role={event.story_role} />}
    />
  );
}
