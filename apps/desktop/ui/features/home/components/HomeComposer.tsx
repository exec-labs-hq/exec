import { TaskComposer, type TaskComposerRuntimeProps } from '../../tasks/public.js';
import { useHomeEntryFlow, type UseHomeEntryFlowOptions } from '../hooks/useHomeEntryFlow.js';
import { HomeDestinationNotice } from './HomeDestinationNotice.js';

export interface HomeComposerProps extends UseHomeEntryFlowOptions {
  taskRuntime: TaskComposerRuntimeProps;
  /** Set while the prompt has nowhere to go, so it can say how to get somewhere. */
  missingDestination: 'nothing-yet' | 'choose' | null;
  onCreateBot?: () => void;
  onOpenProject: () => void;
}

/** Connects Home's entry choices to the shared task composer. */
export function HomeComposer({
  taskRuntime,
  missingDestination,
  onCreateBot,
  onOpenProject,
  ...entryFlow
}: HomeComposerProps): React.JSX.Element {
  const homeEntry = useHomeEntryFlow(entryFlow);

  return (
    <>
      <TaskComposer
        {...taskRuntime}
        layout="home"
        reuseActiveConversation={false}
        homeEntry={homeEntry}
      />
      {missingDestination && (
        <HomeDestinationNotice reason={missingDestination} onCreateBot={onCreateBot} onOpenProject={onOpenProject} />
      )}
    </>
  );
}
