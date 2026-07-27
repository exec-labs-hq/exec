import { Button } from "@astryxdesign/core/Button";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import type { Repository } from "../workspace-model.js";
import type { CadenceTask } from "./cadence-model.js";
import {
  nextAction,
  openComments,
  relativeAge,
  verifiedCount,
} from "./cadence-selectors.js";

export function TaskOverview({
  task,
  repository,
  onNavigate,
  onStart,
}: {
  task: CadenceTask;
  repository: Repository | undefined;
  onNavigate: (target: string) => void;
  onStart: () => void;
}): React.JSX.Element {
  const comments = openComments(task);
  const approved = task.planApprovedVersion === task.planVersion;
  const action =
    approved && task.status === "planning"
      ? { label: "Start implementation", click: onStart }
      : task.status === "review" || task.status === "in_progress"
        ? {
            label:
              task.status === "review" ? "Open review" : "Open verification",
            click: () => onNavigate(`cadence-review:${task.id}`),
          }
        : {
            label: "Open plan",
            click: () => onNavigate(`cadence-plan:${task.id}`),
          };
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[840px] px-8 py-8">
        <header className="flex items-start gap-4 border-b border-border pb-5">
          <div className="min-w-0 flex-1">
            <h1 className="text-[21px] font-semibold tracking-[-0.03em] text-foreground">
              {task.title}
            </h1>
            <div className="mt-1.5 flex items-center gap-2 text-[11.5px] text-muted-foreground">
              <span>{repository?.name ?? "Repository"}</span>
              <span>·</span>
              <StatusDot
                variant={
                  task.status === "done"
                    ? "success"
                    : task.status === "review"
                      ? "warning"
                      : "accent"
                }
                label={task.status.replace("_", " ")}
              />
              <span className="capitalize">
                {task.status.replace("_", " ")}
              </span>
              <span>·</span>
              <span>{relativeAge(task.updatedAt)} ago</span>
            </div>
          </div>
          <Button
            label={action.label}
            variant="primary"
            size="sm"
            onClick={action.click}
          />
        </header>
        <p className="mt-5 max-w-[680px] text-[13.5px] leading-6 text-foreground">
          {task.summary}
        </p>
        <section className="mt-8 border-y border-border py-4">
          <h2 className="text-[10.5px] font-medium uppercase tracking-[0.09em] text-muted-foreground">
            Next action
          </h2>
          <div className="mt-2 flex items-center gap-2">
            <p className="min-w-0 flex-1 text-[13px] text-foreground">
              {nextAction(task)}
            </p>
            <Button
              label="Design canvas"
              variant="ghost"
              size="sm"
              onClick={() => onNavigate(`cadence-canvas:${task.id}`)}
            />
            <Button
              label="Open plan"
              variant="ghost"
              size="sm"
              onClick={() => onNavigate(`cadence-plan:${task.id}`)}
            />
          </div>
        </section>
        <section className="mt-8">
          <h2 className="mb-2 text-[10.5px] font-medium uppercase tracking-[0.09em] text-muted-foreground">
            Checkpoints
          </h2>
          <div className="border-t border-border">
            {task.planSections
              .filter((section) => section.id !== "history")
              .map((section) => (
                <button
                  key={section.id}
                  onClick={() => onNavigate(`cadence-plan:${task.id}`)}
                  className="flex min-h-9 w-full items-center gap-3 border-b border-border px-1 text-left text-[12.5px] hover:bg-muted"
                >
                  <span className="text-success">✓</span>
                  <span className="flex-1 text-foreground">
                    {section.label}
                  </span>
                  {section.id === "verification" && (
                    <span className="text-muted-foreground">
                      {verifiedCount(task)}/{task.verification.length}
                    </span>
                  )}
                  {task.comments.some(
                    (comment) =>
                      comment.sectionId === section.id &&
                      comment.state === "open",
                  ) && (
                    <span className="text-muted-foreground">
                      {
                        task.comments.filter(
                          (comment) =>
                            comment.sectionId === section.id &&
                            comment.state === "open",
                        ).length
                      }{" "}
                      comment
                    </span>
                  )}
                  <span className="text-muted-foreground">Ready</span>
                </button>
              ))}
          </div>
        </section>
        <section className="mt-8">
          <h2 className="mb-2 text-[10.5px] font-medium uppercase tracking-[0.09em] text-muted-foreground">
            Task details
          </h2>
          <dl className="grid max-w-[520px] grid-cols-[120px_1fr] gap-y-2 border-t border-border pt-3 text-[12px]">
            <dt className="text-muted-foreground">Owner</dt>
            <dd className="text-foreground">A Maajith</dd>
            <dt className="text-muted-foreground">Reviewer</dt>
            <dd className="text-foreground">Sarah Chen</dd>
            <dt className="text-muted-foreground">Plan</dt>
            <dd className="text-foreground">
              v{task.planVersion}
              {approved
                ? " · approved"
                : comments
                  ? ` · ${comments} open comments`
                  : " · approval required"}
            </dd>
            <dt className="text-muted-foreground">Worktree</dt>
            <dd className="truncate font-mono text-[11px] text-foreground">
              {task.worktree?.branch ?? "Not created"}
            </dd>
          </dl>
        </section>
      </div>
    </div>
  );
}
