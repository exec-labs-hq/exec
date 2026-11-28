import { canonicalJSON } from "@exec-studio/project";
import { createProjectGraph, type ProjectDoc } from "@exec-studio/sync";
import { HostError } from "./errors";
import type { ProjectSession } from "./session";

export interface StudioConflictState {
  externalChangedFiles: readonly string[];
  mergeConflicts: readonly { pageId: string; file: string }[];
}

export function conflictState(session: ProjectSession): StudioConflictState {
  return {
    externalChangedFiles: [...session.conflicts],
    mergeConflicts: session.mergeConflicts.map((conflict) => ({ ...conflict })),
  };
}

export function assertPageEditable(session: ProjectSession, pageId: string) {
  if (session.mergeConflicts.some((conflict) => conflict.pageId === pageId))
    throw new HostError(
      "conflict",
      "Resolve the file conflict before editing this page.",
    );
}

export function changedNodeIds(before: ProjectDoc, after: ProjectDoc) {
  const ids = new Set([...before.nodes.keys(), ...after.nodes.keys()]);
  return [...ids].filter((id) => {
    const prior = before.nodes.get(id);
    const next = after.nodes.get(id);
    return (
      !prior ||
      !next ||
      canonicalJSON(prior.toJSON()) !== canonicalJSON(next.toJSON())
    );
  });
}

export function admitCandidate(
  session: ProjectSession,
  candidate: ProjectDoc,
  actor: string,
  atomicTool = false,
) {
  const ids = changedNodeIds(session.project, candidate);
  if (atomicTool && ids.length > 10000)
    throw new HostError(
      "too_large",
      "A canvas action can change at most 10,000 nodes.",
    );
  const graph = createProjectGraph(candidate);
  const pages = new Set<string>();
  const pageFor = (id: string, source: typeof graph) =>
    source.closest(id, (node) => node.type === "CANVAS")?.id;
  for (const id of ids) {
    const before = pageFor(id, session.editor.graph);
    const after = pageFor(id, graph);
    if (before) pages.add(before);
    if (after) pages.add(after);
  }
  if (
    canonicalJSON(session.project.pages.toArray()) !==
    canonicalJSON(candidate.pages.toArray())
  )
    session.project.pages.toArray().forEach((page, index) => {
      if (candidate.pages.toArray().indexOf(page) !== index) pages.add(page);
    });
  for (const page of pages) {
    assertPageEditable(session, page);
    session.reservations.check(actor, { page });
  }
  return ids;
}

/** A run can export its own settled work without racing another editing actor. */
export function hasConflictingAgentRunLease(session: ProjectSession, callerActor?: string): boolean {
  for (const run of session.runs.values()) {
    if (run.phase === "running" && run.actor !== callerActor) return true;
  }
  for (const lease of session.leases.list()) {
    if (lease.actor.startsWith("agent:") && lease.actor !== callerActor) return true;
  }
  return false;
}
