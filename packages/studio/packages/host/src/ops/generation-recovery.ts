import { createOrigin } from "@exec-studio/sync";
import type { ProjectSession } from "../session";
import { isOpen, placeholdersOf, placementOf, plugin } from "./generation-state";
import { failPendingTimelineClips } from "./timeline-pending";

/**
 * Contracts 13.2. Called only while a session is freshly loaded, after merge conflicts
 * are known and before layout. Pending and running records become failed/interrupted;
 * outputs, cost, placement and progress stay. Placeholders on merge-conflicted pages are
 * left untouched. Nothing is purchased or retried. A second client attaching to a live
 * session never reaches this function.
 */
function interruptedMessageForKind(kind: string): string {
  if (kind === "voice") return "Voice generation was interrupted. Try again.";
  if (kind === "music") return "Music generation was interrupted. Try again.";
  if (kind === "sfx") return "Sound effect generation was interrupted. Try again.";
  if (kind === "audio") return "Audio generation was interrupted. Try again.";
  if (kind === "transcribe") return "Transcription was interrupted. Try again.";
  return "Image generation was interrupted. Try again.";
}

export function recoverInterrupted(session: ProjectSession): number {
  const interrupted = [...session.project.generations.entries()].filter(
    ([, record]) => isOpen(record.get("state")),
  );
  if (interrupted.length === 0) return 0;
  const graph = session.editor.graph;
  session.binding.transact(
    createOrigin({ actor: "system:recovery", label: "Interrupted generations" }),
    () => {
      for (const [id, record] of interrupted) {
        const kind = String(record.get("kind") ?? "image");
        record.set("state", "failed");
        record.set("error", {
          code: "interrupted",
          message: placementOf(record).mode === "asset"
            ? "Generation was interrupted. An earlier attempt may have reached the service. Check before starting a new take."
            : interruptedMessageForKind(kind),
        });
        failPendingTimelineClips(session, id);
        for (const nodeId of placeholdersOf(record)) {
          const node = graph.getNode(nodeId);
          if (!node) continue;
          const page = graph.closest(nodeId, (item) => item.type === "CANVAS")?.id;
          if (session.mergeConflicts.some((conflict) => conflict.pageId === page))
            continue;
          graph.updateNode(nodeId, {
            pluginData: [
              ...node.pluginData.filter((entry) => entry.pluginId !== "studio"),
              ...plugin(id, "failed"),
            ],
          });
        }
      }
    },
  );
  session.autosave.changed();
  return interrupted.length;
}
