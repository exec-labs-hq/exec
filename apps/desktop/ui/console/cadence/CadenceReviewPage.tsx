import { Button } from "@astryxdesign/core/Button";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import type { CadenceTask } from "./cadence-model.js";
import { useCadence } from "./CadenceProvider.js";
import { mergeBlocker } from "./cadence-reducer.js";
import { verifiedCount } from "./cadence-selectors.js";
import { PageHeader } from "./cadence-ui.js";

export function CadenceReviewPage({
  task,
  onNavigate,
}: {
  task: CadenceTask;
  onNavigate: (target: string) => void;
}): React.JSX.Element {
  const { state, dispatch } = useCadence();
  const blocker = mergeBlocker(task);
  const verified = verifiedCount(task);
  const advanceVerification = (): void => {
    const item = task.verification.find((entry) => entry.state !== "passed");
    if (item)
      dispatch({
        type: "HARNESS_SET_VERIFICATION",
        taskId: task.id,
        itemId: item.id,
        state: "passed",
      });
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={`Review · ${task.title}`}
        subtitle={`Plan v${task.planVersion} · Verification ${verified}/${task.verification.length}`}
      >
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
        {state.persona === "reviewer" ? (
          <Button
            label="Approve changes"
            variant="primary"
            size="sm"
            isDisabled={!task.codeReviewRequested}
            onClick={() =>
              dispatch({ type: "REVIEWER_APPROVE_CODE", taskId: task.id })
            }
          />
        ) : (
          <Button
            label="Merge pull request"
            variant="primary"
            size="sm"
            isDisabled={!!blocker}
            tooltip={blocker ?? undefined}
            onClick={() => dispatch({ type: "OWNER_MERGE", taskId: task.id })}
          />
        )}
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[860px] px-6 py-6">
          <div className="grid grid-cols-3 border-y border-border py-3 text-[11.5px]">
            <div>
              <p className="text-muted-foreground">Required reviewer</p>
              <p className="mt-1 text-foreground">Sarah Chen</p>
            </div>
            <div>
              <p className="text-muted-foreground">Approval</p>
              <p className="mt-1 flex items-center gap-2 text-foreground">
                <StatusDot
                  variant={
                    task.codeApprovedRevision === task.codeRevision
                      ? "success"
                      : "warning"
                  }
                  label="Code approval"
                />
                {task.codeApprovedRevision === task.codeRevision
                  ? "Approved"
                  : "Pending"}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">CI</p>
              <p className="mt-1 capitalize text-foreground">
                {task.ciState.replace("_", " ")}
              </p>
            </div>
          </div>
          <section className="mt-7">
            <div className="flex items-center">
              <h2 className="text-[12.5px] font-medium text-foreground">
                Verification
              </h2>
              <span className="ml-auto text-[11px] text-muted-foreground">
                {verified}/{task.verification.length}
              </span>
            </div>
            <div className="mt-2 border-t border-border">
              {task.verification.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start gap-3 border-b border-border py-2.5"
                >
                  <span
                    className={
                      item.state === "passed"
                        ? "text-success"
                        : item.state === "failed"
                          ? "text-danger"
                          : item.state === "running"
                            ? "text-primary"
                            : "text-muted-foreground"
                    }
                  >
                    {item.state === "passed"
                      ? "✓"
                      : item.state === "running"
                        ? "◐"
                        : "○"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] text-foreground">
                      {item.criterion}
                    </p>
                    <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                      {item.evidence ?? item.method}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </section>
          <section className="mt-7">
            <h2 className="text-[12.5px] font-medium text-foreground">
              Review gate
            </h2>
            <div className="mt-2 border-y border-border py-3 text-[12px] text-foreground">
              {blocker ? (
                <span className="text-muted-foreground">{blocker}</span>
              ) : (
                <span className="text-success">
                  All requirements satisfied. Merge is available.
                </span>
              )}
            </div>
          </section>
          <div className="mt-6 flex flex-wrap gap-2">
            {state.persona === "owner" &&
              verified < task.verification.length && (
                <Button
                  label="Pass next verification"
                  variant="secondary"
                  size="sm"
                  onClick={advanceVerification}
                />
              )}
            {state.persona === "owner" &&
              verified === task.verification.length &&
              !task.codeReviewRequested && (
                <Button
                  label="Request code review"
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    dispatch({
                      type: "OWNER_REQUEST_CODE_REVIEW",
                      taskId: task.id,
                    })
                  }
                />
              )}
            {task.codeApprovedRevision === task.codeRevision &&
              task.ciState !== "passed" && (
                <Button
                  label="Simulate CI pass"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    dispatch({
                      type: "HARNESS_SET_CI",
                      taskId: task.id,
                      state: "passed",
                    })
                  }
                />
              )}
          </div>
        </div>
      </div>
    </div>
  );
}
