import * as Y from "yjs";
import { createOrigin, transact, type Origin } from "@exec-studio/sync";
import { HostError } from "../errors";
import { captureNodes, trackNodes } from "../run-changes";
import type { GenerationOutput } from "../schema";
import type { ProjectSession } from "../session";
import { refreshSessionConnectors } from "./drawing/connectors";
import { completeAudioPlaceholder } from "./generation-audio";
import { completeAssetGeneration } from "./generation-assets";
import {
  generationChanged,
  getRememberedGeneration,
  isAudioKind,
  isOpen,
  placementOf,
  plugin,
  updateRememberedGeneration,
} from "./generation-state";
import { imageFill, mediaKindOf } from "./media";
import {
  cancelPendingTimelineClips,
  failPendingTimelineClips,
  settlePendingTimelineClips,
} from "./timeline-pending";

function recordOrigin(record: Y.Map<unknown>): Origin {
  return createOrigin({
    actor: String(record.get("actor")),
    runId: record.get("runId") as string | undefined,
    clientId: record.get("clientId") as string | undefined,
    label: placementOf(record).clip ? "Generate timeline audio" : "Generate images",
  });
}

export function completeGeneration(
  session: ProjectSession,
  id: string,
  outputs: GenerationOutput[],
  costUsd?: string,
  partial?: true,
) {
  const record = session.project.generations.get(id);
  const ghost = getRememberedGeneration(session, id);
  if (!record && !ghost) {
    throw new HostError("not_found", "Generation request does not exist.");
  }
  const kind = String(record?.get("kind") ?? ghost?.kind ?? "image");
  const audioReq = isAudioKind(kind);
  const currentState = record ? record.get("state") : ghost!.state;
  if (!isOpen(currentState)) {
    throw new HostError(
      "conflict",
      audioReq ? "Audio request is already finished." : "Image request is already finished.",
    );
  }
  const placement = record
    ? placementOf(record)
    : {
        placeholders: ghost!.placeholders,
        mode: ghost!.mode,
        target: ghost!.target,
        clip: ghost!.clip,
        initialDur: ghost!.initialDur,
        createdTrack: ghost!.createdTrack,
      };
  if (placement.mode === "asset") {
    return completeAssetGeneration(session, record, id, audioReq, outputs, costUsd, partial);
  }
  const { placeholders, clip } = placement;
  const expectedCount = clip ? 1 : placeholders.length;
  const validCount = partial
    ? outputs.length > 0 && outputs.length < expectedCount
    : outputs.length === expectedCount;
  if (!validCount || outputs.some((output) => !session.project.media.has(output.hash))) {
    throw new HostError(
      "invalid_arguments",
      clip || audioReq ? "Audio result is incomplete." : "Image results are incomplete.",
    );
  }
  if (clip) {
    const output = outputs[0]!;
    const media = session.project.media.get(output.hash)!;
    if (output.kind !== "audio" || mediaKindOf(media) !== "audio" || media.get("ext") !== output.ext) {
      throw new HostError("invalid_arguments", "Register the audio result before placing it on the timeline.");
    }
  }
  const partialError = partial
    ? {
        code: "partial_result",
        message: `${outputs.length} of ${placeholders.length} images were generated.`,
      }
    : undefined;
  updateRememberedGeneration(session, id, {
    state: partial ? "failed" : "done",
    outputs,
    done: partial ? outputs.length : expectedCount,
    ...(partial ? { partial: true, error: partialError } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  });
  if (!record) return { nodeIds: [] as string[] };

  const nodeIds: string[] = [];
  const hasLiveNodes = placeholders.some((nodeId) => Boolean(session.editor.graph.getNode(nodeId)));
  if (hasLiveNodes) {
    const before = captureNodes(session, placeholders);
    const origin = recordOrigin(record);
    const applyNodes = () =>
      session.binding.transact(origin, () => {
        for (const [index, output] of outputs.entries()) {
          const placeholder = placeholders[index];
          const node = placeholder ? session.editor.graph.getNode(placeholder) : undefined;
          if (!node) continue;
          if (output.kind === "audio") {
            completeAudioPlaceholder(session, id, node, output);
            nodeIds.push(node.id);
            continue;
          }
          const fillTarget = placement.mode === "fill" && placement.target === node.id;
          session.editor.graph.updateNode(node.id, {
            name: fillTarget ? node.name : node.name.replace(" · generating", ""),
            fills: fillTarget ? [...node.fills, ...imageFill(output.hash)] : imageFill(output.hash),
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
            if (node) {
              session.editor.graph.updateNode(nodeId, {
                pluginData: [
                  ...node.pluginData.filter((entry) => entry.pluginId !== "studio"),
                  ...plugin(id, "failed"),
                ],
              });
            }
          }
        }
      });
    const owner = record.get("clientId") as string | undefined;
    if (owner && session.clients.has(owner)) session.personHistory.boundary(owner, applyNodes);
    else applyNodes();
    trackNodes(session, origin, before);
  }

  transact(
    session.project,
    createOrigin({ actor: "system:generation", label: "Complete generation" }),
    () => {
      if (partial && partialError) {
        record.set("partial", true);
        record.set("done", outputs.length);
        record.set("error", partialError);
      }
      record.set("state", partial ? "failed" : "done");
      record.set(
        "outputs",
        outputs.map((output) => output.hash),
      );
      if (costUsd !== undefined) record.set("costUsd", costUsd);
      settlePendingTimelineClips(session, id, outputs[0], nodeIds[0], {
        initialDur: placement.initialDur,
        inTx: true,
      });
    },
  );
  generationChanged(session, id, record);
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
  const ghost = getRememberedGeneration(session, id);
  if (!record && !ghost) {
    throw new HostError("not_found", "Generation request does not exist.");
  }
  const currentState = record ? record.get("state") : ghost!.state;
  if (!isOpen(currentState)) return {};
  updateRememberedGeneration(session, id, {
    state: "failed",
    error: { code, message },
    ...(costUsd !== undefined && ghost?.costUsd === undefined ? { costUsd } : {}),
    ...(jobId !== undefined && ghost?.jobId === undefined ? { jobId } : {}),
  });
  if (!record) return {};

  const { placeholders } = placementOf(record);
  session.binding.transact(
    createOrigin({ actor: "system:generation", label: "Fail generation" }),
    () => {
      record.set("state", "failed");
      record.set("error", { code, message });
      if (costUsd !== undefined && !record.has("costUsd")) record.set("costUsd", costUsd);
      if (jobId !== undefined && !record.has("jobId")) record.set("jobId", jobId);
      for (const nodeId of placeholders) {
        const node = session.editor.graph.getNode(nodeId);
        if (node) {
          session.editor.graph.updateNode(nodeId, {
            pluginData: [
              ...node.pluginData.filter((entry) => entry.pluginId !== "studio"),
              ...plugin(id, "failed"),
            ],
          });
        }
      }
      failPendingTimelineClips(session, id, true);
    },
  );
  generationChanged(session, id, record);
  return {};
}

export function cancelGeneration(session: ProjectSession, id: string) {
  const record = session.project.generations.get(id);
  const ghost = getRememberedGeneration(session, id);
  if (!record && !ghost) {
    throw new HostError("not_found", "Generation request does not exist.");
  }
  const currentState = record ? record.get("state") : ghost!.state;
  if (!isOpen(currentState)) return {};
  updateRememberedGeneration(session, id, { state: "cancelled" });
  if (!record) return {};

  const placement = placementOf(record);
  session.binding.transact(
    createOrigin({ actor: "system:generation", label: "Cancel generation" }),
    () => {
      record.set("state", "cancelled");
      for (const nodeId of placement.placeholders) {
        const node = session.editor.graph.getNode(nodeId);
        if (!node?.pluginData.some((e) => e.pluginId === "studio" && e.value === id)) continue;
        if (placement.mode === "fill" && placement.target === nodeId) {
          session.editor.graph.updateNode(nodeId, {
            pluginData: node.pluginData.filter((entry) => entry.pluginId !== "studio"),
          });
        } else {
          session.editor.graph.deleteNode(nodeId);
        }
      }
      cancelPendingTimelineClips(session, id, placement.createdTrack, true);
    },
  );
  generationChanged(session, id, record);
  return {};
}

export function undoRun(session: ProjectSession, runId: string) {
  const pending = [...session.project.generations.entries()].filter(
    ([, record]) => record.get("runId") === runId && isOpen(record.get("state")),
  );
  const cancelled = pending.map(([id, record]) => ({ id, record: record.toJSON() }));
  const undone = session.history.undoRun(runId);
  session.binding.transact(
    createOrigin({ actor: "system:cancel", label: "Cancel run generations" }),
    () => {
      for (const item of cancelled) {
        const record = new Y.Map(Object.entries({ ...item.record, state: "cancelled" }));
        session.project.generations.set(item.id, record);
        updateRememberedGeneration(session, item.id, { state: "cancelled" });
        const placement = item.record.placement as { placeholders: string[]; createdTrack?: string };
        for (const id of placement.placeholders) {
          if (
            session.editor.graph
              .getNode(id)
              ?.pluginData.some((entry) => entry.pluginId === "studio" && entry.value === item.id)
          ) {
            session.editor.graph.deleteNode(id);
          }
        }
        cancelPendingTimelineClips(session, item.id, placement.createdTrack, true);
        generationChanged(session, item.id, record);
      }
    },
  );
  const run = session.runs.get(runId);
  if (run) refreshSessionConnectors(session, [run.pageId]);
  if (run?.phase === "running") session.leases.release(run.leaseId, run.actor);
  if (run) run.phase = "undone";
  return { undone, cancelledGenerations: cancelled.length };
}
