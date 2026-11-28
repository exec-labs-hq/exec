import * as Y from "yjs";
import { createOrigin } from "@exec-studio/sync";
import { HostError } from "../errors";
import type { GenerationOutput } from "../schema";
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
export const isAudioKind = (kind: unknown) =>
  kind === "audio" || kind === "music" || kind === "voice" || kind === "sfx";
export interface GenerationPlacement {
  placeholders: string[];
  mode?: string;
  target?: string;
  clip?: string;
  initialDur?: number;
  createdTrack?: string;
}
export interface RememberedGeneration {
  kind: string;
  total: number;
  placeholders: string[];
  mode?: string;
  target?: string;
  clip?: string;
  initialDur?: number;
  createdTrack?: string;
  state: "pending" | "running" | "done" | "failed" | "cancelled";
  done: number;
  partial?: true;
  outputs?: GenerationOutput[];
  costUsd?: string;
  jobId?: string;
  error?: { code: string; message: string };
}
const rememberedBySession = new WeakMap<ProjectSession, Map<string, RememberedGeneration>>();
export function rememberGeneration(session: ProjectSession, id: string, record: Y.Map<unknown>): void {
  let map = rememberedBySession.get(session);
  if (!map) {
    map = new Map();
    rememberedBySession.set(session, map);
  }
  const placement = placementOf(record);
  map.set(id, {
    kind: String(record.get("kind") ?? "image"),
    total: Number(record.get("total") ?? 1),
    placeholders: [...placement.placeholders],
    mode: placement.mode,
    target: placement.target,
    clip: placement.clip,
    initialDur: placement.initialDur,
    createdTrack: placement.createdTrack,
    state: "pending",
    done: 0,
  });
}
export function getRememberedGeneration(session: ProjectSession, id: string): RememberedGeneration | undefined {
  return rememberedBySession.get(session)?.get(id);
}
export function updateRememberedGeneration(
  session: ProjectSession,
  id: string,
  patch: Partial<RememberedGeneration>,
): void {
  const current = rememberedBySession.get(session)?.get(id);
  if (current) Object.assign(current, patch);
}
export function placementOf(record: Y.Map<unknown>): GenerationPlacement {
  return record.get("placement") as GenerationPlacement;
}
export function placeholdersOf(record: Y.Map<unknown>): string[] {
  return placementOf(record).placeholders;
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
  const record = session.project.generations.get(id);
  const ghost = getRememberedGeneration(session, id);
  if (!record && !ghost) {
    throw new HostError("not_found", "Image request does not exist.");
  }
  const kind = String(record?.get("kind") ?? ghost?.kind ?? "image");
  const audio = isAudioKind(kind);
  const state = record ? record.get("state") : ghost!.state;
  if (!isOpen(state)) {
    throw new HostError("conflict", audio ? "Audio request is already finished." : "Image request is already finished.");
  }
  const total = Number(record ? record.get("total") : ghost!.total);
  if (!Number.isSafeInteger(done) || done < 0 || done > total) {
    throw new HostError("invalid_arguments", audio ? "Audio progress is invalid." : "Image progress is invalid.");
  }
  const previous = Number(record ? (record.get("done") ?? 0) : ghost!.done);
  if (done < previous) {
    throw new HostError("conflict", audio ? "Audio progress cannot go back." : "Image progress cannot go back.");
  }
  if (state === "running" && done === previous) return {};
  updateRememberedGeneration(session, id, { state: "running", done });
  if (!record) return {};
  session.binding.transact(
    createOrigin({ actor: "system:generation", label: audio ? "Audio progress" : "Image progress" }),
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
  const { placeholders, clip, mode } = placementOf(record);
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
    ...(clip ? { clip } : {}),
  };
  if (state === "done" && mode === "asset") {
    const asset = record.get("asset") as { hash?: unknown; ext?: unknown } | undefined;
    const media = typeof asset?.hash === "string" ? session.project.media.get(asset.hash) : undefined;
    if (!media || media.get("ext") !== asset?.ext) {
      throw new HostError("unavailable", "The generated media is missing from the project.");
    }
    status.assets = [{ ...asset, mime: media.get("mime") }];
  }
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
