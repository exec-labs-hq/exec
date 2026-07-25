import { useEffect } from "react";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import type { Project } from "../workspace-model.js";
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
  projects,
  onNavigate,
  onStartImplementation,
  onCreateProject,
  showHarnessControls,
}: {
  route: CadenceRoute;
  projects: Project[];
  onNavigate: (target: string) => void;
  onStartImplementation: (repositoryId: string) => void;
  onCreateProject: () => void;
  showHarnessControls: boolean;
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
        projects={projects}
        onNavigate={onNavigate}
        onCreateProject={onCreateProject}
      />
    );
  else if (route.kind === "kanban")
    content = <KanbanPage projects={projects} onNavigate={onNavigate} />;
  else if (route.kind === "artifacts")
    content = <ArtifactLibrary projects={projects} onNavigate={onNavigate} />;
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
        project={projects.find((project) => project.id === task.repositoryId)}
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
        project={projects.find((project) => project.id === task.repositoryId)}
        onNavigate={onNavigate}
      />
    );
  else if (route.kind === "plan")
    content = <PlanPage task={task} onNavigate={onNavigate} />;
  else content = <CadenceReviewPage task={task} onNavigate={onNavigate} />;
  return (
    <div className="cadence-root relative h-full min-h-0 overflow-hidden">
      {showHarnessControls && (
        <div className="absolute bottom-3 left-1/2 z-[80] -translate-x-1/2 rounded-full border border-border-strong bg-floating-panel/95 p-1 shadow-floating backdrop-blur-xl">
          <SegmentedControl
            label="Harness persona"
            size="sm"
            value={state.persona}
            onChange={(persona) =>
              dispatch({
                type: "SET_PERSONA",
                persona: persona as "owner" | "reviewer",
              })
            }
          >
            <SegmentedControlItem value="owner" label="Owner" />
            <SegmentedControlItem value="reviewer" label="Reviewer" />
          </SegmentedControl>
        </div>
      )}
      {content}
    </div>
  );
}
