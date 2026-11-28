import type { Origin } from "@exec-studio/sync";
import { assertPageEditable } from "../admission";
import { HostError } from "../errors";
import type { GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { assertCapacity, newRecord, resolveRefs } from "./generation-record";
import { beginTimelineAudio, isGeneratedAudio } from "./generation-timeline-audio";
import {
  findGeneration,
  generationChanged,
  isAudioKind,
  isOpen,
  placementOf,
  placeholdersOf,
  plugin,
  rememberGeneration,
} from "./generation-state";
import { captureNodes, trackNodes } from "../run-changes";

/**
 * Contracts 13.9 (P3). Checks 1 and 2: the source is a failed record with a recorded
 * request, and nobody has claimed `retryOf` for it yet. Read-only.
 */
export function retrySource(session: ProjectSession, id: string) {
  const record = findGeneration(session, id);
  const audio = isAudioKind(record.get("kind"));
  if (record.get("state") !== "failed") {
    throw new HostError("conflict", audio ? "Only failed audio can be retried." : "Only a failed image can be retried.");
  }
  if (record.get("partial") === true) {
    throw new HostError("conflict", "Keep the generated images and request the missing images separately.");
  }
  const request = record.get("request") as GenerationRequest | undefined;
  if (!request || typeof request !== "object") {
    throw new HostError("invalid_arguments", audio ? "This audio request cannot be retried." : "This image cannot be retried.");
  }
  if (request.assetOnly) {
    throw new HostError("invalid_arguments", "Use a new request ID to generate another take.");
  }
  if (isGeneratedAudio(request) && !request.place) {
    throw new HostError("invalid_arguments", "Choose a timeline location and generate audio again.");
  }
  for (const other of session.project.generations.values()) {
    if (other.get("retryOf") === id && other.get("state") !== "cancelled") {
      throw new HostError("conflict", audio ? "This audio request was already retried." : "This image request was already retried.");
    }
  }
  return { record, request, total: Number(record.get("total")) };
}

/** Claims retryOf and re-arms the SAME placeholders in one operation, before any effect. */
export function beginRetry(
  session: ProjectSession,
  generationId: string,
  retryOf: string,
  origin: Origin,
) {
  assertCapacity(session, generationId);
  const { record: source, request } = retrySource(session, retryOf);
  if (isGeneratedAudio(request)) {
    return beginTimelineAudio(session, generationId, request, origin, { id: retryOf, clip: placementOf(source).clip });
  }
  const graph = session.editor.graph;
  const placeholders = placeholdersOf(source);
  const claimedElsewhere = new Set<string>();
  for (const other of session.project.generations.values())
    if (isOpen(other.get("state")))
      for (const id of placeholdersOf(other)) claimedElsewhere.add(id);
  const pages = new Set<string>();
  for (const nodeId of placeholders) {
    const node = graph.getNode(nodeId);
    const owner = node?.pluginData.find(
      (entry) => entry.pluginId === "studio" && entry.key === "generation",
    );
    if (!node || owner?.value !== retryOf)
      throw new HostError("conflict", "The failed images changed. Generate again instead.");
    if (claimedElsewhere.has(nodeId))
      throw new HostError("busy", "This layer is already generating an image.");
    const page = graph.closest(nodeId, (item) => item.type === "CANVAS")?.id;
    if (!page) throw new HostError("conflict", "The failed images changed. Generate again instead.");
    pages.add(page);
  }
  for (const page of pages) {
    assertPageEditable(session, page);
    session.reservations.check(origin.actor, { page });
  }
  const refs = resolveRefs(session, request);
  const before = captureNodes(session, placeholders);
  const apply = () =>
    session.binding.transact(origin, () => {
      for (const nodeId of placeholders) {
        const node = graph.getNode(nodeId)!;
        graph.updateNode(nodeId, {
          pluginData: [
            ...node.pluginData.filter((entry) => entry.pluginId !== "studio"),
            ...plugin(generationId, "pending"),
          ],
        });
      }
      const placement = source.get("placement") as Record<string, unknown>;
      session.project.generations.set(
        generationId,
        newRecord(session, generationId, origin, request, refs, { ...placement, placeholders: [...placeholders] }, retryOf),
      );
    });
  if (origin.clientId) session.personHistory.boundary(origin.clientId, apply);
  else apply();
  const savedRecord = session.project.generations.get(generationId)!;
  rememberGeneration(session, generationId, savedRecord);
  generationChanged(session, generationId, savedRecord);
  trackNodes(session, origin, before);
  return { placeholders: [...placeholders], refs };
}
