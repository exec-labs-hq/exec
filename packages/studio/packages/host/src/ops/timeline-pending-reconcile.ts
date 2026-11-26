import { hasTimeline, readTimeline } from "@exec-studio/project";
import { createOrigin } from "@exec-studio/sync";
import type { GenerationOutput } from "../schema";
import type { ProjectSession } from "../session";
import {
  getRememberedGeneration,
  isOpen,
  placementOf,
  plugin,
} from "./generation-state";
import { mediaKindOf } from "./media";
import {
  cancelPendingTimelineClips,
  failPendingTimelineClips,
  settlePendingTimelineClips,
} from "./timeline-pending";

function fallbackOutputFromRecord(session: ProjectSession, id: string): GenerationOutput | undefined {
  const ghost = getRememberedGeneration(session, id);
  if (ghost?.outputs?.[0]) return ghost.outputs[0];
  const record = session.project.generations.get(id);
  const hash = (record?.get("outputs") as string[] | undefined)?.[0];
  const media = hash ? session.project.media.get(hash) : undefined;
  if (!hash || !media) return undefined;
  const ext = String(media.get("ext"));
  if (mediaKindOf(media) === "audio") {
    return { kind: "audio", hash, ext: ext as "mp3", durationMs: Number(media.get("durationMs") ?? 0) };
  }
  return {
    hash,
    ext: ext as "png",
    width: Math.max(1, Number(media.get("width") ?? 1)),
    height: Math.max(1, Number(media.get("height") ?? 1)),
  };
}

export function reconcileUndoRedoGenerations(session: ProjectSession): void {
  session.binding.transact(
    createOrigin({ actor: "system:generation", label: "Reconcile generation state" }),
    () => {
      for (const [id, record] of session.project.generations) {
        const ghost = getRememberedGeneration(session, id);
        if (!ghost || isOpen(ghost.state) || !isOpen(record.get("state"))) continue;
        record.set("state", ghost.state);
        if (ghost.outputs) record.set("outputs", ghost.outputs.map((o) => o.hash));
        if (ghost.costUsd !== undefined) record.set("costUsd", ghost.costUsd);
        if (ghost.jobId !== undefined) record.set("jobId", ghost.jobId);
        if (ghost.partial) {
          record.set("partial", true);
          record.set("done", ghost.done);
        }
        if (ghost.error) record.set("error", ghost.error);
        if (ghost.state === "failed" || ghost.state === "cancelled") {
          for (const nodeId of ghost.placeholders) {
            const node = session.editor.graph.getNode(nodeId);
            if (!node) continue;
            if (ghost.state === "cancelled" && !(ghost.mode === "fill" && ghost.target === nodeId)) {
              session.editor.graph.deleteNode(nodeId);
            } else {
              session.editor.graph.updateNode(nodeId, {
                pluginData: [
                  ...node.pluginData.filter((e) => e.pluginId !== "studio"),
                  ...(ghost.state === "failed" ? plugin(id, "failed") : []),
                ],
              });
            }
          }
        }
      }
      if (!hasTimeline(session.project.doc)) return;
      const pendingIds = new Set(
        readTimeline(session.project.doc).clips.map((c) => c.pending).filter((p): p is string => Boolean(p)),
      );
      for (const id of pendingIds) {
        const record = session.project.generations.get(id);
        const ghost = getRememberedGeneration(session, id);
        const state = record ? String(record.get("state")) : ghost?.state;
        if (!state || isOpen(state)) continue;
        if (state === "done") {
          settlePendingTimelineClips(session, id, fallbackOutputFromRecord(session, id), undefined, {
            initialDur: record ? placementOf(record).initialDur : ghost?.initialDur,
            inTx: true,
          });
        } else if (state === "cancelled") {
          cancelPendingTimelineClips(
            session,
            id,
            record ? placementOf(record).createdTrack : ghost?.createdTrack,
            true,
          );
        } else {
          failPendingTimelineClips(session, id, true);
        }
      }
    },
  );
}
