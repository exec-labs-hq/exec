import { useEffect, useRef, useState } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Markdown } from "@astryxdesign/core/Markdown";
import { Selector } from "@astryxdesign/core/Selector";
import { TextArea } from "@astryxdesign/core/TextArea";
import type { CadenceTask, PlanSectionId } from "./cadence-model.js";
import { useCadence } from "./CadenceProvider.js";
import {
  openComments,
  selectedComments,
  verifiedCount,
} from "./cadence-selectors.js";

function Verification({ task }: { task: CadenceTask }): React.JSX.Element {
  return (
    <div className="mt-4 border-t border-border">
      {task.verification.map((item) => (
        <div
          key={item.id}
          className="flex gap-3 border-b border-border py-2.5 text-[12.5px]"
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
              : item.state === "failed"
                ? "!"
                : item.state === "running"
                  ? "◐"
                  : "○"}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-foreground">{item.criterion}</p>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {item.state === "running"
                ? `Running · ${item.method}`
                : (item.evidence ?? item.method)}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}

export function PlanPage({
  task,
  onNavigate,
}: {
  task: CadenceTask;
  onNavigate: (target: string) => void;
}): React.JSX.Element {
  const { state, dispatch } = useCadence();
  const [active, setActive] = useState<PlanSectionId>("summary");
  const [commentBody, setCommentBody] = useState("");
  const [commentSection, setCommentSection] = useState<PlanSectionId>("design");
  const [commentsOpen, setCommentsOpen] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const refs = useRef(new Map<PlanSectionId, HTMLElement>());
  const comments = openComments(task);
  const selected = selectedComments(task);
  useEffect(() => {
    const hash = window.location.hash.slice(1) as PlanSectionId;
    if (refs.current.has(hash))
      requestAnimationFrame(() =>
        refs.current.get(hash)?.scrollIntoView({ block: "start" }),
      );
  }, []);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort(
            (a, b) => a.boundingClientRect.top - b.boundingClientRect.top,
          )[0];
        if (visible?.target.id) setActive(visible.target.id as PlanSectionId);
      },
      { root, rootMargin: "-10% 0px -70%", threshold: 0 },
    );
    refs.current.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, []);
  const jump = (id: PlanSectionId): void => {
    setActive(id);
    refs.current
      .get(id)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
    history.replaceState(null, "", `#${id}`);
  };
  const submitComment = (): void => {
    if (!commentBody.trim()) return;
    dispatch({
      type: "REVIEWER_ADD_COMMENT",
      taskId: task.id,
      sectionId: commentSection,
      body: commentBody,
      selectedText:
        task.planSections.find((section) => section.id === commentSection)
          ?.label ?? "",
    });
    setCommentBody("");
  };
  return (
    <div
      className={`relative grid h-full min-h-0 max-[1050px]:grid-cols-[168px_minmax(0,1fr)] ${commentsOpen ? "grid-cols-[184px_minmax(0,1fr)_320px]" : "grid-cols-[184px_minmax(0,1fr)]"}`}
    >
      <aside className="min-h-0 overflow-y-auto border-r border-border bg-sidebar/45 px-2 py-4">
        <p className="mb-2 px-2 text-[10px] font-medium uppercase tracking-[0.09em] text-muted-foreground">
          Plan
        </p>
        {task.planSections.map((section) => {
          const count = task.comments.filter(
            (comment) =>
              comment.sectionId === section.id && comment.state === "open",
          ).length;
          return (
            <button
              key={section.id}
              onClick={() => jump(section.id)}
              className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[11.5px] transition-colors ${active === section.id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
            >
              <span className="text-success">✓</span>
              <span className="min-w-0 flex-1 truncate">{section.label}</span>
              {count > 0 && <Badge label={count} variant="neutral" />}
            </button>
          );
        })}
      </aside>
      <main className="flex min-h-0 flex-col">
        <header className="flex h-[58px] shrink-0 items-center gap-3 border-b border-border px-5">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium text-foreground">
              {task.title} · plan.md
            </p>
            <p className="mt-0.5 text-[10.5px] text-muted-foreground">
              v{task.planVersion} ·{" "}
              {task.planApprovedVersion === task.planVersion
                ? "Approved by Sarah"
                : task.planReviewRequested
                  ? "Review requested"
                  : "Draft"}
            </p>
          </div>
          <Button
            label={`Comments ${comments}`}
            variant="ghost"
            size="sm"
            onClick={() => setCommentsOpen((open) => !open)}
          />
          {state.persona === "owner" ? (
            <>
              <Button label="Edit" variant="ghost" size="sm" />
              {comments > 0 ? (
                <Button
                  label="Ask Exec to revise"
                  variant="secondary"
                  size="sm"
                  isDisabled={selected === 0}
                  onClick={() =>
                    dispatch({
                      type: "OWNER_REQUEST_REVISION",
                      taskId: task.id,
                    })
                  }
                />
              ) : !task.planReviewRequested &&
                task.planApprovedVersion !== task.planVersion ? (
                <Button
                  label={
                    task.planVersion > 3
                      ? "Re-request review"
                      : "Request review"
                  }
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    dispatch({
                      type: "OWNER_REREQUEST_PLAN_REVIEW",
                      taskId: task.id,
                    })
                  }
                />
              ) : null}
            </>
          ) : (
            <Button
              label="Approve"
              variant="primary"
              size="sm"
              isDisabled={!task.planReviewRequested || comments > 0}
              tooltip={
                comments > 0
                  ? "Owner must address open comments and re-request review"
                  : undefined
              }
              onClick={() =>
                dispatch({ type: "REVIEWER_APPROVE_PLAN", taskId: task.id })
              }
            />
          )}
        </header>
        {state.proposedRevision ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-6">
            <div className="mx-auto max-w-[680px]">
              <div className="mb-5">
                <h1 className="text-[17px] font-semibold text-foreground">
                  Proposed plan revision
                </h1>
                <p className="mt-1 text-[11.5px] text-muted-foreground">
                  v{state.proposedRevision.fromVersion} → draft v
                  {state.proposedRevision.fromVersion + 1} ·{" "}
                  {state.proposedRevision.addressedCommentIds.length} comments
                  addressed
                </p>
              </div>
              <div className="border-y border-border">
                {state.proposedRevision.additions.map((addition, index) => (
                  <div
                    key={`${addition.sectionId}-${index}`}
                    className="flex gap-3 border-b border-border px-2 py-3 last:border-b-0"
                  >
                    <span className="font-mono text-success">+</span>
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                        {addition.sectionId}
                      </p>
                      <p className="mt-1 text-[12.5px] leading-5 text-foreground">
                        {addition.text}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  label="Reject"
                  variant="secondary"
                  size="sm"
                  onClick={() => dispatch({ type: "OWNER_REJECT_REVISION" })}
                />
                <Button
                  label="Accept revision"
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    dispatch({ type: "OWNER_ACCEPT_REVISION", taskId: task.id })
                  }
                />
              </div>
            </div>
          </div>
        ) : (
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto scroll-smooth px-8 pb-28 pt-8"
          >
            <article className="mx-auto max-w-[680px]">
              <h1 className="mb-8 text-[21px] font-semibold tracking-[-0.03em] text-foreground">
                {task.title}
              </h1>
              {task.planSections.map((section) => (
                <section
                  id={section.id}
                  key={section.id}
                  ref={(node) => {
                    if (node) refs.current.set(section.id, node);
                    else refs.current.delete(section.id);
                  }}
                  className="scroll-mt-6 pb-7"
                >
                  <Markdown
                    density="compact"
                    contentWidth={680}
                    headingLevelStart={2}
                  >
                    {section.markdown}
                  </Markdown>
                  {section.id === "verification" && (
                    <Verification task={task} />
                  )}
                </section>
              ))}
            </article>
          </div>
        )}
      </main>
      <aside
        className={`${commentsOpen ? "" : "hidden"} min-h-0 overflow-y-auto border-l border-border bg-sidebar max-[1050px]:absolute max-[1050px]:inset-y-0 max-[1050px]:right-0 max-[1050px]:z-30 max-[1050px]:w-[320px] max-[1050px]:shadow-floating`}
      >
        <header className="flex h-[58px] items-center border-b border-border px-4">
          <h2 className="text-[12.5px] font-medium text-foreground">
            Comments
          </h2>
          <span className="ml-auto text-[11px] text-muted-foreground">
            {comments} open
          </span>
        </header>
        <div className="p-3">
          {task.comments.map((comment) => (
            <label
              key={comment.id}
              className={`mb-2 block border-b border-border px-1 pb-3 ${comment.state === "addressed" ? "opacity-50" : ""}`}
            >
              <div className="flex items-center gap-2">
                {state.persona === "owner" && comment.state === "open" && (
                  <CheckboxInput
                    label={`Select comment: ${comment.body}`}
                    isLabelHidden
                    size="sm"
                    value={comment.selectedByOwner}
                    onChange={() =>
                      dispatch({
                        type: "OWNER_TOGGLE_COMMENT",
                        taskId: task.id,
                        commentId: comment.id,
                      })
                    }
                  />
                )}
                <strong className="text-[11.5px] font-medium text-foreground">
                  Sarah Chen
                </strong>
                <span className="ml-auto text-[10px] text-muted-foreground">
                  {comment.sectionId}
                </span>
              </div>
              <p className="mt-2 text-[12px] leading-[18px] text-foreground">
                {comment.body}
              </p>
              <p className="mt-1.5 truncate border-l border-border-strong pl-2 text-[10.5px] text-muted-foreground">
                “{comment.selectedText}”
              </p>
            </label>
          ))}
          {state.persona === "reviewer" && (
            <div className="mt-4 space-y-2">
              <Selector
                label="Comment section"
                isLabelHidden
                size="sm"
                value={commentSection}
                onChange={(value) => setCommentSection(value as PlanSectionId)}
                options={task.planSections
                  .filter((section) => section.id !== "history")
                  .map((section) => ({
                    value: section.id,
                    label: section.label,
                  }))}
              />
              <TextArea
                label="Add a comment"
                isLabelHidden
                size="sm"
                rows={3}
                value={commentBody}
                placeholder="Add a comment…"
                onChange={(value) => setCommentBody(value)}
              />
              <div className="mt-2 flex justify-end">
                <Button
                  label="Comment"
                  variant="secondary"
                  size="sm"
                  isDisabled={!commentBody.trim()}
                  onClick={submitComment}
                />
              </div>
            </div>
          )}
          {state.persona === "owner" && comments > 0 && (
            <div className="sticky bottom-0 mt-4 border-t border-border bg-sidebar pt-3">
              <Button
                label={`Ask Exec to revise${selected ? ` (${selected})` : ""}`}
                variant="primary"
                size="sm"
                isDisabled={selected === 0}
                onClick={() =>
                  dispatch({ type: "OWNER_REQUEST_REVISION", taskId: task.id })
                }
              />
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
