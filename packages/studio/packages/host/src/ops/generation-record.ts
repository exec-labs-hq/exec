import * as Y from "yjs";
import type { Origin } from "@exec-studio/sync";
import type { GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { isOpen } from "./generation-state";
import { mediaKindOf } from "./media";

/** Contracts 13.9: shared by a fresh begin and a retry. */
export const MAX_ACTIVE = 4;

export function assertCapacity(session: ProjectSession, generationId: string) {
  if (session.project.generations.has(generationId))
    throw new HostError("conflict", "This generation request already exists.");
  const active = [...session.project.generations.values()].filter((record) =>
    isOpen(record.get("state")),
  );
  if (active.length >= MAX_ACTIVE)
    throw new HostError("busy", "Too many generations are running.");
}

export function resolveRefs(session: ProjectSession, request: GenerationRequest) {
  const graph = session.editor.graph;
  const kind = request.kind ?? "image";
  if (kind === "voice") {
    return request.refs.map((id) => {
      const node = graph.getNode(id);
      const hash = node?.media?.kind === "audio" ? node.media.hash : undefined;
      const media = hash ? session.project.media.get(hash) : undefined;
      if (!media || mediaKindOf(media) !== "audio") {
        throw new HostError(
          "invalid_arguments",
          "Choose a registered audio clip as a voice reference.",
        );
      }
      return {
        hash: String(media.get("hash")),
        ext: String(media.get("ext")),
        kind: "audio" as const,
      };
    });
  }
  return request.refs.map((id) => {
    const node = graph.getNode(id);
    const hash = node?.fills.find((fill) => fill.type === "IMAGE")?.imageHash;
    const media = hash ? session.project.media.get(hash) : undefined;
    if (!media || mediaKindOf(media) !== "image")
      throw new HostError(
        "invalid_arguments",
        "Choose a registered image as a reference.",
      );
    return { hash: String(media.get("hash")), ext: String(media.get("ext")) };
  });
}

export function newRecord(
  session: ProjectSession,
  id: string,
  origin: Origin,
  request: GenerationRequest,
  refs: { hash: string }[],
  placement: Record<string, unknown>,
  retryOf?: string,
) {
  const kind = request.kind ?? "image";
  const savedModels = session.project.settings.get("models") as
    | Record<string, string | undefined>
    | undefined;
  return new Y.Map<unknown>(
    Object.entries({
      id,
      at: new Date().toISOString(),
      actor: origin.actor,
      ...(origin.clientId ? { clientId: origin.clientId } : {}),
      ...(origin.runId ? { runId: origin.runId } : {}),
      kind,
      model: request.model ?? savedModels?.[kind],
      ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
      ...(request.text !== undefined ? { text: request.text } : {}),
      params: request.params ?? {},
      refs: refs.map((ref) => ref.hash),
      placement,
      request,
      ...(retryOf ? { retryOf } : {}),
      state: "pending",
      outputs: [],
      total: request.count,
    }),
  );
}
