import type { CadenceState, CadenceTask } from "./cadence-model.js";

export function filteredTasks(state: CadenceState): CadenceTask[] {
  const query = state.filters.query.trim().toLowerCase();
  return state.tasks.filter((task) => {
    if (
      state.filters.repositoryId !== "all" &&
      task.repositoryId !== state.filters.repositoryId
    )
      return false;
    if (state.filters.ownership === "owned" && task.ownerId !== "user-maajith")
      return false;
    if (
      state.filters.ownership === "review_requested" &&
      !task.planReviewRequested &&
      !task.codeReviewRequested
    )
      return false;
    return (
      !query || `${task.title} ${task.summary}`.toLowerCase().includes(query)
    );
  });
}
export function openComments(task: CadenceTask): number {
  return task.comments.filter((comment) => comment.state === "open").length;
}
export function selectedComments(task: CadenceTask): number {
  return task.comments.filter(
    (comment) => comment.state === "open" && comment.selectedByOwner,
  ).length;
}
export function verifiedCount(task: CadenceTask): number {
  return task.verification.filter((item) => item.state === "passed").length;
}
export function relativeAge(timestamp: number): string {
  const minutes = Math.max(1, Math.round((Date.now() - timestamp) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
export function nextAction(task: CadenceTask): string {
  const comments = openComments(task);
  if (task.status === "done")
    return task.pullRequest
      ? `Merged in PR #${task.pullRequest.number}`
      : "Complete";
  if (comments > 0)
    return `Address ${comments} reviewer comment${comments === 1 ? "" : "s"}, then re-request review.`;
  if (task.planReviewRequested)
    return "Requested reviewer is reviewing the plan.";
  if (task.planApprovedVersion !== task.planVersion)
    return task.phase === "Draft revised"
      ? "Re-request plan review."
      : "Plan approval is required.";
  if (task.status === "in_progress")
    return `Exec is implementing · ${task.phase}.`;
  if (task.status === "review")
    return "Requested reviewer is reviewing verified changes.";
  return task.phase;
}
