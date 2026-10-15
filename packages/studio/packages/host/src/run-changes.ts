import { canonicalJSON } from "@exec-studio/project";
import type { Origin, ProjectDoc } from "@exec-studio/sync";
import { changedNodeIds } from "./admission";
import type { ProjectSession } from "./session";

export function captureNodes(session: ProjectSession, ids: readonly string[]) {
  return new Map(
    ids.map((id) => [
      id,
      session.project.nodes.has(id)
        ? canonicalJSON(session.project.nodes.get(id)!.toJSON())
        : undefined,
    ]),
  );
}

export function trackNodes(
  session: ProjectSession,
  origin: Origin,
  before: Map<string, string | undefined>,
) {
  const run = origin.runId ? session.runs.get(origin.runId) : undefined;
  if (!run || run.actor !== origin.actor || run.phase !== "running") return;
  for (const [id, prior] of before) {
    const value = session.project.nodes.get(id);
    const after = value ? canonicalJSON(value.toJSON()) : undefined;
    const existing = run.changes.get(id);
    run.changes.set(id, { before: existing ? existing.before : prior, after });
  }
}

export function trackCandidate(
  session: ProjectSession,
  origin: Origin,
  candidate: ProjectDoc,
) {
  const run = origin.runId ? session.runs.get(origin.runId) : undefined;
  if (!run || run.actor !== origin.actor || run.phase !== "running") return;
  for (const id of changedNodeIds(session.project, candidate)) {
    const prior = session.project.nodes.get(id);
    const next = candidate.nodes.get(id);
    const existing = run.changes.get(id);
    run.changes.set(id, {
      before: existing
        ? existing.before
        : prior
          ? canonicalJSON(prior.toJSON())
          : undefined,
      after: next ? canonicalJSON(next.toJSON()) : undefined,
    });
  }
}
