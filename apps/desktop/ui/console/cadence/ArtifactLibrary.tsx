import { Badge } from "@astryxdesign/core/Badge";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { Repository } from "../workspace-model.js";
import { useCadence } from "./CadenceProvider.js";
import {
  filteredTasks,
  openComments,
  relativeAge,
} from "./cadence-selectors.js";
import { EmptyCadence, PageHeader, RepositorySelect } from "./cadence-ui.js";

function ArtifactPreview({
  taskId,
  taskTitle,
  planVersion,
  onNavigate,
}: {
  taskId: string;
  taskTitle: string;
  planVersion: number;
  onNavigate: (target: string) => void;
}): React.JSX.Element {
  return (
    <section className="pt-5">
      <div className="flex items-center gap-2">
        <h2 className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
          Preview · {taskTitle}
        </h2>
        <span className="text-[10.5px] text-muted-foreground">sample</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate(`cadence-canvas:${taskId}`)}
          className="group flex flex-col overflow-hidden rounded-card border border-border bg-card/70 text-left shadow-inset-hairline transition-[border-color,transform] duration-(--duration-fast) hover:-translate-y-px hover:border-border-strong"
        >
          <div className="relative h-[104px] overflow-hidden border-b border-border bg-sidebar/40">
            <div className="absolute left-3 top-3 h-6 w-24 rounded-sm border border-border-strong bg-card" />
            <div className="absolute left-16 top-12 h-10 w-28 rounded-sm border border-primary/45 bg-primary/10" />
            <div className="absolute bottom-3 right-4 h-8 w-16 rounded-sm border border-border-strong bg-card" />
            <div className="absolute left-[52px] top-9 h-[3px] w-14 rotate-12 bg-border-strong" />
          </div>
          <div className="flex items-center gap-2 px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
              Design canvas
            </span>
            <span className="text-[10.5px] text-muted-foreground group-hover:text-foreground">
              Open →
            </span>
          </div>
        </button>
        <button
          type="button"
          onClick={() => onNavigate(`cadence-plan:${taskId}`)}
          className="group flex flex-col overflow-hidden rounded-card border border-border bg-card/70 text-left shadow-inset-hairline transition-[border-color,transform] duration-(--duration-fast) hover:-translate-y-px hover:border-border-strong"
        >
          <div className="h-[104px] space-y-2 border-b border-border bg-sidebar/40 p-3">
            <div className="h-2 w-3/4 rounded bg-border-strong" />
            <div className="h-2 w-full rounded bg-border" />
            <div className="h-2 w-5/6 rounded bg-border" />
            <div className="h-2 w-2/3 rounded bg-border" />
          </div>
          <div className="flex items-center gap-2 px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
              plan.md · v{planVersion}
            </span>
            <span className="text-[10.5px] text-muted-foreground group-hover:text-foreground">
              Open →
            </span>
          </div>
        </button>
        <div className="flex flex-col overflow-hidden rounded-card border border-border bg-card/70 shadow-inset-hairline">
          <div className="h-[104px] space-y-1.5 border-b border-border bg-sidebar/40 p-3">
            {["passed", "passed", "running", "unchecked"].map((entry, index) => (
              <div key={index} className="flex items-center gap-2">
                <span
                  className={
                    entry === "passed"
                      ? "text-success"
                      : entry === "running"
                        ? "text-primary"
                        : "text-muted-foreground"
                  }
                >
                  {entry === "passed" ? "✓" : entry === "running" ? "◐" : "○"}
                </span>
                <span className="h-2 flex-1 rounded bg-border" />
              </div>
            ))}
          </div>
          <div className="px-3 py-2.5 text-[12px] font-medium text-foreground">
            Verification matrix
          </div>
        </div>
        <div className="flex flex-col overflow-hidden rounded-card border border-border bg-card/70 shadow-inset-hairline">
          <div className="h-[104px] space-y-1 border-b border-border bg-sidebar/40 p-3 font-mono text-[10px]">
            <p className="truncate text-success">+ store.rs</p>
            <p className="truncate text-success">+ uploadManager.ts</p>
            <p className="truncate text-danger">- legacyResume.ts</p>
            <p className="truncate text-muted-foreground">3 files · +182 −24</p>
          </div>
          <div className="px-3 py-2.5 text-[12px] font-medium text-foreground">
            Diff summary
          </div>
        </div>
      </div>
    </section>
  );
}

export function ArtifactLibrary({
  repositories,
  onNavigate,
}: {
  repositories: Repository[];
  onNavigate: (target: string) => void;
}): React.JSX.Element {
  const { state, dispatch } = useCadence();
  const tasks = filteredTasks(state);
  const previewTask =
    tasks.find((task) => task.id === state.selectedTaskId) ?? tasks[0];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Artifacts"
        subtitle="Plans, canvases, and review outputs per cadence task"
      >
        <RepositorySelect
          repositories={repositories}
          value={state.filters.repositoryId}
          onChange={(repositoryId) =>
            dispatch({ type: "SET_FILTERS", filters: { repositoryId } })
          }
        />
        <TextInput
          label="Search plans"
          isLabelHidden
          size="sm"
          value={state.filters.query}
          placeholder="Search plans"
          onChange={(value) =>
            dispatch({ type: "SET_FILTERS", filters: { query: value } })
          }
          width={170}
        />
      </PageHeader>
      {state.tasks.length === 0 ? (
        <EmptyCadence kind="artifacts" onNew={() => onNavigate("new")} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-10">
          {previewTask && (
            <ArtifactPreview
              taskId={previewTask.id}
              taskTitle={previewTask.title}
              planVersion={previewTask.planVersion}
              onNavigate={onNavigate}
            />
          )}
          {repositories.map((repository) => {
            const rows = tasks.filter(
              (task) => task.repositoryId === repository.id,
            );
            if (!rows.length) return null;
            return (
              <section key={repository.id} className="pt-5">
                <h2 className="sticky top-0 z-10 border-b border-border bg-background/95 pb-2 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground backdrop-blur-xl">
                  {repository.name}
                </h2>
                <div>
                  {rows.map((task) => {
                    const comments = openComments(task);
                    return (
                      <button
                        key={task.id}
                        type="button"
                        onClick={() => {
                          dispatch({ type: "SELECT_TASK", taskId: task.id });
                          onNavigate(`cadence-plan:${task.id}`);
                        }}
                        className="grid min-h-11 w-full grid-cols-[minmax(180px,1.5fr)_90px_minmax(120px,1fr)_80px_54px] items-center gap-3 border-b border-border px-1 text-left text-[12px] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                      >
                        <span className="truncate font-medium text-foreground">
                          {task.title}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          plan.md · v{task.planVersion}
                        </span>
                        <span className="truncate text-muted-foreground">
                          {task.phase}
                        </span>
                        <span className="text-muted-foreground">Sarah</span>
                        <span className="text-right text-muted-foreground">
                          {comments ? (
                            <Badge label={comments} variant="neutral" />
                          ) : (
                            relativeAge(task.updatedAt)
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
          {tasks.length === 0 && (
            <div className="py-20 text-center text-[12.5px] text-muted-foreground">
              No plans match your filters.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
