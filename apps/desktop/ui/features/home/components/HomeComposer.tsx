import { TaskComposer, type TaskComposerRuntimeProps } from '../../tasks/public.js';
import { useHomeEntryFlow, type UseHomeEntryFlowOptions } from '../hooks/useHomeEntryFlow.js';

export interface HomeComposerProps extends UseHomeEntryFlowOptions {
  scopeId: string | null;
  taskRuntime: TaskComposerRuntimeProps;
}

/** Connects Home's entry choices to the shared task composer. */
export function HomeComposer({
  scopeId,
  taskRuntime,
  ...entryFlow
}: HomeComposerProps): React.JSX.Element {
  const homeEntry = useHomeEntryFlow(entryFlow);

  return (
    <TaskComposer
      {...taskRuntime}
      scopeId={scopeId}
      layout="home"
      reuseActiveConversation={false}
      homeEntry={homeEntry}
    />
  );
}
