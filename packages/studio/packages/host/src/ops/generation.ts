import * as Y from "yjs";
import { fitEnclosingGroups } from "@exec-studio/scene-graph";
import { createOrigin, type Origin } from "@exec-studio/sync";
import { imageFill } from "./media";
import type { GenerationOutput, GenerationRequest } from "../schema";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { NEW_GROUP, planPlacement } from "./placement";
import { captureNodes, trackNodes } from "../run-changes";
import {
  audioPlaceholderFill,
  completeAudioPlaceholder,
} from "./generation-audio";
import { ensureTimelineRoot } from "@exec-studio/project";
import { beginTranscribeGeneration } from "./generation-transcribe";
import { generationChanged, plugin } from "./generation-state";
import { assertCapacity, newRecord, resolveRefs } from "./generation-record";
import { refreshSessionConnectors } from "./drawing/connectors";
import { placePendingAudioTimelineClip } from "./timeline-pending";
function recordOrigin(record: Y.Map<unknown>): Origin {
  return createOrigin({
    actor: String(record.get("actor")),
    runId: record.get("runId") as string | undefined,
    clientId: record.get("clientId") as string | undefined,
    label: "Generate images",
  });
}
const event = generationChanged;
export function beginGeneration(
  session: ProjectSession,
  generationId: string,
  request: GenerationRequest,
  origin: Origin,
) {
  if (request.kind === "transcribe") {
    return beginTranscribeGeneration(session, generationId, request, origin);
  }
  assertCapacity(session, generationId);
  const graph = session.editor.graph;
  const refs = resolveRefs(session, request);
  // The whole placement resolves (and every refusal is raised) before any document mutation.
  const plan = planPlacement(session, origin, request);
  // Validate resolved geometry before history or document mutation, including parent offsets.
  for (const item of plan.items) {
    const parent = item.parentId === NEW_GROUP ? plan.group : graph.getAbsolutePosition(item.parentId);
    const x = (parent?.x ?? NaN) + item.x;
    const y = (parent?.y ?? NaN) + item.y;
    if (![item.x, item.y, item.width, item.height, x, y,
      item.x + item.width, item.y + item.height,
      x + item.width, y + item.height].every(Number.isFinite)
      || item.width <= 0 || item.height <= 0) {
      throw new HostError("invalid_arguments", "Canvas placement bounds are invalid.");
    }
  }
  const target = plan.target ? graph.getNode(plan.target) : undefined;
  const placeholders: string[] = [];
  const filled: { id: string; name: string; type: string }[] = [];
  let groupId = request.group;
  let createdGroup: string | undefined;
  let placedClip: string | undefined;
  if (request.place) ensureTimelineRoot(session.project.doc);
  const before = captureNodes(session, target ? [target.id] : []);
  const apply = () =>
    session.binding.transact(origin, () => {
    placedClip = placePendingAudioTimelineClip(session, generationId, request);
    if (plan.group) {
      createdGroup = graph.createNode("GROUP", plan.pageId, plan.group).id;
      groupId = createdGroup;
    }
    for (const item of plan.items) {
      const existing = item.existing ? graph.getNode(item.existing) : undefined;
      if (existing) {
        graph.updateNode(existing.id, {
          pluginData: [
            ...existing.pluginData.filter((entry) => entry.pluginId !== "studio"),
            ...plugin(generationId, "pending"),
          ],
        });
        placeholders.push(existing.id);
        filled.push({ id: existing.id, name: existing.name, type: existing.type });
        continue;
      }
      const isAudio = (request.kind ?? "image") !== "image";
      const node = graph.createNode(
        "RECTANGLE",
        item.parentId === NEW_GROUP ? (createdGroup as string) : item.parentId,
        {
          name: `${item.name} · generating`,
          width: item.width,
          height: item.height,
          x: item.x,
          y: item.y,
          fills: isAudio ? [audioPlaceholderFill()] : [],
          ...(isAudio ? { media: { kind: "audio", pending: true } } : {}),
          pluginData: plugin(generationId, "pending"),
        },
      );
      placeholders.push(node.id);
      filled.push({ id: node.id, name: node.name, type: node.type });
    }
    // A created GROUP starts at a default size; fit it to the images it now holds.
    if (createdGroup) fitEnclosingGroups(graph, [createdGroup]);
    const record = newRecord(session, generationId, origin, request, refs, {
      mode: plan.mode,
      ...(plan.target ? { target: plan.target } : {}),
      ...(groupId ? { group: groupId } : {}),
      placeholders,
    });
    session.project.generations.set(generationId, record);
    });
  // A person's begin is exactly one undo step: explicit boundaries, no capture timing.
  if (origin.clientId) session.personHistory.boundary(origin.clientId, apply);
  else if (origin.runId && request.place) {
    const manager = session.history.forActor(origin.actor, { runId: origin.runId });
    manager.stopCapturing();
    try { apply(); } finally { manager.stopCapturing(); }
  } else apply();
  event(session, generationId, session.project.generations.get(generationId)!);
  for (const id of [...placeholders, ...(createdGroup ? [createdGroup] : [])])
    if (!before.has(id)) before.set(id, undefined);
  trackNodes(session, origin, before);
  return { placeholders, refs, filled, ...(placedClip ? { clip: placedClip } : {}) };
}
export function completeGeneration(
  session: ProjectSession,
  id: string,
  outputs: GenerationOutput[],
  costUsd?: string,
  partial?: true,
) {
  const record = session.project.generations.get(id);
  if (!record)
    throw new HostError("not_found", "Image request does not exist.");
  if (!["pending", "running"].includes(String(record.get("state"))))
    throw new HostError("conflict", "Image request is already finished.");
  const placeholders = (record.get("placement") as { placeholders: string[] })
    .placeholders;
  const validCount = partial
    ? outputs.length > 0 && outputs.length < placeholders.length
    : outputs.length === placeholders.length;
  if (
    !validCount ||
    outputs.some((output) => !session.project.media.has(output.hash))
  )
    throw new HostError("invalid_arguments", "Image results are incomplete.");
  const nodeIds: string[] = [];
  const before = captureNodes(session, placeholders);
  const placement = record.get("placement") as { mode?: string; target?: string };
  const apply = () =>
    session.binding.transact(recordOrigin(record), () => {
    for (const [index, output] of outputs.entries()) {
      const node = session.editor.graph.getNode(placeholders[index]);
      if (!node) continue;
      if (output.kind === "audio") {
        completeAudioPlaceholder(session, id, node, output);
        nodeIds.push(node.id);
        continue;
      }
      // A fill target keeps its paints and children. Fills paint in array order, so the image
      // is appended to land on top of them, as a newly added fill does in the inspector.
      const fillTarget = placement.mode === "fill" && placement.target === node.id;
      session.editor.graph.updateNode(node.id, {
        name: fillTarget ? node.name : node.name.replace(" · generating", ""),
        fills: fillTarget
          ? [...node.fills, ...imageFill(output.hash)]
          : imageFill(output.hash),
        pluginData: [
          ...node.pluginData.filter((entry) => entry.pluginId !== "studio"),
          ...plugin(id, "done"),
        ],
      });
      nodeIds.push(node.id);
    }
    if (partial) {
      for (const nodeId of placeholders.slice(outputs.length)) {
        const node = session.editor.graph.getNode(nodeId);
        if (node) session.editor.graph.updateNode(nodeId, {
          pluginData: [
            ...node.pluginData.filter((entry) => entry.pluginId !== "studio"),
            ...plugin(id, "failed"),
          ],
        });
      }
      record.set("partial", true);
      record.set("done", outputs.length);
      record.set("error", {
        code: "partial_result",
        message: `${outputs.length} of ${placeholders.length} images were generated.`,
      });
    }
    record.set("state", partial ? "failed" : "done");
    record.set(
      "outputs",
      outputs.map((output) => output.hash),
    );
    if (costUsd !== undefined) record.set("costUsd", costUsd);
    });
  // A person's completion is exactly one undo step, but only while that client is still
  // attached: a late completion for a closed client never recreates its history.
  const owner = record.get("clientId") as string | undefined;
  if (owner && session.clients.has(owner))
    session.personHistory.boundary(owner, apply);
  else apply();
  event(session, id, record);
  trackNodes(session, recordOrigin(record), before);
  return { nodeIds };
}
export function failGeneration(
  session: ProjectSession,
  id: string,
  code: string,
  message: string,
  costUsd?: string,
  jobId?: string,
) {
  const record = session.project.generations.get(id);
  if (!record)
    throw new HostError("not_found", "Image request does not exist.");
  if (!["pending", "running"].includes(String(record.get("state")))) return {};
  const before = captureNodes(
    session,
    (record.get("placement") as { placeholders: string[] }).placeholders,
  );
  session.binding.transact(recordOrigin(record), () => {
    record.set("state", "failed");
    record.set("error", { code, message });
    // Known provider cost and gateway job survival across local failure; never overwrite.
    if (costUsd !== undefined && !record.has("costUsd"))
      record.set("costUsd", costUsd);
    if (jobId !== undefined && !record.has("jobId"))
      record.set("jobId", jobId);
    for (const nodeId of (record.get("placement") as { placeholders: string[] })
      .placeholders) {
      const node = session.editor.graph.getNode(nodeId);
      if (node)
        session.editor.graph.updateNode(nodeId, {
          pluginData: [
            ...node.pluginData.filter((entry) => entry.pluginId !== "studio"),
            ...plugin(id, "failed"),
          ],
        });
    }
  });
  event(session, id, record);
  trackNodes(session, recordOrigin(record), before);
  return {};
}
export function undoRun(session: ProjectSession, runId: string) {
  const pending = [...session.project.generations.entries()].filter(
    ([, record]) =>
      record.get("runId") === runId &&
      ["pending", "running"].includes(String(record.get("state"))),
  );
  const cancelled = pending.map(([id, record]) => ({
    id,
    record: record.toJSON(),
  }));
  const undone = session.history.undoRun(runId);
  session.binding.transact(
    createOrigin({ actor: "system:cancel", label: "Cancel run images" }),
    () => {
      for (const item of cancelled) {
        const record = new Y.Map(
          Object.entries({ ...item.record, state: "cancelled" }),
        );
        session.project.generations.set(item.id, record);
        const placement = item.record.placement as { placeholders: string[] };
        for (const id of placement.placeholders)
          if (
            session.editor.graph
              .getNode(id)
              ?.pluginData.some(
                (entry) =>
                  entry.pluginId === "studio" && entry.value === item.id,
              )
          )
            session.editor.graph.deleteNode(id);
        event(session, item.id, record);
      }
    },
  );
  const run = session.runs.get(runId);
  if (run) refreshSessionConnectors(session, [run.pageId]);
  if (run?.phase === "running") session.leases.release(run.leaseId, run.actor);
  if (run) run.phase = "undone";
  return { undone, cancelledGenerations: cancelled.length };
}
