import { studioSyncPush, studioUndo, studioRedo } from "../../../platform/tauri/studio/sync.js";
import type { StudioHistoryState } from "../../../platform/tauri/studio/contracts.js";
import type { PendingCommit } from "./project-queue.js";
import type { createProjectNative } from "./project-native.js";
import { encode } from "./project-bytes.js";

/** The one queued-commit push of a session: this project and client, the person origin, the commit label. */
export const createSessionPush =
  (projectId: string, clientId: string) =>
  async (commit: PendingCommit): Promise<StudioHistoryState> =>
    (
      await studioSyncPush({
        project_id: projectId,
        client_id: clientId,
        update: encode(commit.update),
        origin: { actor: "person:ui", clientId, label: commit.label },
      })
    ).history;

/** Person undo or redo through the native owner, always with the current state vector. */
export const createPersonHistory =
  (native: Pick<ReturnType<typeof createProjectNative>, "mutate">, identity: { project_id: string; client_id: string }) =>
  async (kind: "undo" | "redo"): Promise<void> => {
    const invoke = kind === "undo" ? studioUndo : studioRedo;
    await native.mutate((vector) => invoke({ ...identity, state_vector: vector }));
  };
