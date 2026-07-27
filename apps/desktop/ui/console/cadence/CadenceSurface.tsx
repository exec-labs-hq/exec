import { useEffect } from "react";
import type { Repository } from "../workspace-model.js";
import type { CadenceRoute } from "./cadence-model.js";
import { useCadence } from "./CadenceProvider.js";
import { CadenceNewWork } from "./CadenceNewWork.js";
import { KanbanPage } from "./KanbanPage.js";
import { ArtifactLibrary } from "./ArtifactLibrary.js";
import { TaskOverview } from "./TaskOverview.js";
import { PlanPage } from "./PlanPage.js";
import { CanvasPreviewPage } from "./CanvasPreviewPage.js";
import { CadenceReviewPage } from "./CadenceReviewPage.js";

export function CadenceSurface({
  route,
  repositories,
  onNavigate,
  onStartImplementation,
  onCreateRepository,
}: {
  route: CadenceRoute;
  repositories: Repository[];
  onNavigate: (target: string) => void;
  onStartImplementation: (repositoryId: string) => void;
  onCreateRepository: () => void;
}): React.JSX.Element {
  const { state, dispatch } = useCadence();
  const task =
    "taskId" in route
      ? state.tasks.find((item) => item.id === route.taskId)
      : undefined;
  useEffect(() => {
    if (task && state.selectedTaskId !== task.id)
      dispatch({ type: "SELECT_TASK", taskId: task.id });
  }, [dispatch, state.selectedTaskId, task?.id]);
  let content: React.JSX.Element;
  if (route.kind === "new")
    content = (
      <CadenceNewWork
        repositories={repositories}
        onNavigate={onNavigate}
        onCreateRepository={onCreateRepository}
      />
    );
  else if (route.kind === "kanban")
    content = <KanbanPage repositories={repositories} onNavigate={onNavigate} />;
  else if (route.kind === "artifacts")
    content = <ArtifactLibrary repositories={repositories} onNavigate={onNavigate} />;
  else if (!task)
    content = (
      <div className="grid h-full place-items-center text-[12.5px] text-muted-foreground">
        Task not found.
      </div>
    );
  else if (route.kind === "task")
    content = (
      <TaskOverview
        task={task}
        repository={repositories.find((repository) => repository.id === task.repositoryId)}
        onNavigate={onNavigate}
        onStart={() => {
          dispatch({ type: "OWNER_START_IMPLEMENTATION", taskId: task.id });
          onStartImplementation(task.repositoryId);
        }}
      />
    );
  else if (route.kind === "canvas")
    content = (
      <CanvasPreviewPage
        task={task}
        repository={repositories.find((repository) => repository.id === task.repositoryId)}
        onNavigate={onNavigate}
      />
    );
  else if (route.kind === "plan")
    content = <PlanPage task={task} onNavigate={onNavigate} />;
  else content = <CadenceReviewPage task={task} onNavigate={onNavigate} />;
  return (
    <div className="cadence-root relative h-full min-h-0 overflow-hidden">
      {content}
    </div>
  );
}
