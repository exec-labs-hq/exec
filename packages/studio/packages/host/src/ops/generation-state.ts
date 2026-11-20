import * as Y from "yjs";
import { createOrigin } from "@exec-studio/sync";
import { HostError } from "../errors";
import type { ProjectSession } from "../session";

/** Contracts 13.2: immediate generation state. Waiting belongs to native, outside the host queue. */
export function plugin(id: string, state: string) {
  return [
    { pluginId: "studio", key: "generation", value: id },
    { pluginId: "studio", key: "generationState", value: state },
  ];
}
export const isOpen = (state: unknown) =>
  state === "pending" || state === "running";
export function placeholdersOf(record: Y.Map<unknown>): string[] {
  return (record.get("placement") as { placeholders: string[] }).placeholders;
}
export function findGeneration(session: ProjectSession, id: string) {
  const record = session.project.generations.get(id);
  if (!record)
    throw new HostError("not_found", "Image request does not exist.");
  return record;
}
/** Emits the existing generation.changed event with the actual progress count. */
export function generationChanged(
  session: ProjectSession,
  id: string,
  record: Y.Map<unknown>,
) {
  const state = record.get("state");
  session.event("generation.changed", {
    generationId: id,
    kind: String(record.get("kind") ?? "image"),
    state,
    done:
      state === "done"
        ? record.get("total")
        : Number(record.get("done") ?? 0),
    total: record.get("total"),
  });
}
/**
 * Monotonic progress for a nonterminal record. The first call sets running.
 * It writes through system:generation, so it is never a person or run undo step.
 * An unchanged repeat is a no-op, which keeps the distinct writes at most total + 1.
 */
export function progressGeneration(
  session: ProjectSession,
  id: string,
  done: number,
) {
  const record = findGeneration(session, id);
  if (!isOpen(record.get("state")))
    throw new HostError("conflict", "Image request is already finished.");
  const total = Number(record.get("total"));
  if (!Number.isSafeInteger(done) || done < 0 || done > total)
    throw new HostError("invalid_arguments", "Image progress is invalid.");
  const previous = Number(record.get("done") ?? 0);
  if (done < previous)
    throw new HostError("conflict", "Image progress cannot go back.");
  if (record.get("state") === "running" && done === previous) return {};
  session.binding.transact(
    createOrigin({ actor: "system:generation", label: "Image progress" }),
    () => {
      record.set("state", "running");
      record.set("done", done);
    },
  );
  generationChanged(session, id, record);
  return {};
}
/** Immediate read: partial failures retain the delivered node ids alongside their error. */
export function generationStatus(session: ProjectSession, id: string) {
  const record = findGeneration(session, id);
  const kind = String(record.get("kind") ?? "image");
  const state = String(record.get("state"));
  const total = Number(record.get("total"));
  const done = state === "done" ? total : Number(record.get("done") ?? 0);
  const started = Date.parse(String(record.get("at") ?? ""));
  const elapsedS = Number.isFinite(started)
    ? Math.max(0, Math.floor((Date.now() - started) / 1000))
    : 0;
  const placeholders = placeholdersOf(record);
  const partial = record.get("partial") === true;
  const error = record.get("error");
  const items = placeholders.map((node, index) => {
    if (state === "done" || (partial && index < done)) {
      return { node, state: "done" };
    }
    if (state === "failed") {
      return {
        node,
        state: "failed",
        ...(error !== undefined ? { error } : {}),
      };
    }
    return { node, state };
  });
  const status: Record<string, unknown> = {
    kind,
    state,
    done,
    total,
    elapsedS,
    items,
  };
  if (state === "done" && placeholders.length > 0) status.nodeIds = [...placeholders];
  if (partial) {
    status.partial = true;
    status.nodeIds = placeholders.slice(0, done);
  }
  if (state === "failed") status.error = error;
  if (record.get("words") !== undefined) status.words = record.get("words");
  if (typeof record.get("language") === "string") status.language = record.get("language");
  if (typeof record.get("captionClipId") === "string") status.captionClipId = record.get("captionClipId");
  return status;
}
