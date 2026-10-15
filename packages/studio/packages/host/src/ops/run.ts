import type { ProjectSession, Run } from "../session";
import { HostError } from "../errors";
export function beginRun(
  session: ProjectSession,
  runId: string,
  actor: string,
  pageId?: string,
) {
  if (actor !== `agent:${runId}`)
    throw new HostError("invalid_arguments", "Canvas run actor is invalid.");
  const current = session.runs.get(runId);
  if (current?.phase === "running") return { leaseId: current.leaseId };
  if (
    current ||
    [...session.runs.values()].some((run) => run.phase === "running")
  )
    throw new HostError("busy", "Another run is working on this canvas.");
  if (session.runs.size >= 128)
    throw new HostError(
      "busy",
      "Canvas run history is full. Reopen the canvas to continue.",
    );
  const page = pageId ?? session.editor.state.currentPageId;
  if (session.editor.graph.getNode(page)?.type !== "CANVAS")
    throw new HostError("not_found", "Canvas page does not exist.");
  const lease = session.leases.acquire(actor, { page }, "Agent canvas run");
  session.runs.set(runId, {
    id: runId,
    actor,
    pageId: page,
    leaseId: lease.id,
    changes: new Map(),
    phase: "running",
  });
  session.history.forActor(actor, { runId });
  session.event("run.changed", { runId, phase: "starting" });
  return { leaseId: lease.id };
}
export function runSummary(session: ProjectSession, run: Run) {
  if (run.summary) return run.summary;
  let created = 0,
    updated = 0,
    deleted = 0;
  for (const { before, after } of run.changes.values()) {
    if (before === after) continue;
    if (before === undefined) created++;
    else if (after === undefined) deleted++;
    else updated++;
  }
  const images = [...session.project.generations.values()]
    .filter((record) => record.get("runId") === run.id)
    .flatMap((record) => (record.get("outputs") as string[]) ?? []);
  return { created, updated, deleted, images };
}
export function endRun(
  session: ProjectSession,
  runId: string,
  outcome: string,
) {
  const run = session.runs.get(runId);
  if (!run) throw new HostError("not_found", "Canvas run does not exist.");
  if (run.phase === "running") {
    run.summary = runSummary(session, run);
    run.changes.clear();
    session.leases.release(run.leaseId, run.actor);
    run.phase = outcome;
    session.event("run.changed", { runId, phase: outcome });
  }
  return { summary: runSummary(session, run) };
}
