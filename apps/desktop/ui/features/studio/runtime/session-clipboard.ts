import * as Y from "yjs";
import { studioClipboardPaste } from "../../../platform/tauri/studio/clipboard.js";
import type { StudioHistoryState } from "../../../platform/tauri/studio/contracts.js";
import type { createProjectNative } from "./project-native.js";
import { encode } from "./project-bytes.js";

export type PasteOutcome = "scene" | "image" | "none" | "refused";
/** Failures a person can retry that must not tear the whole canvas down into recovery. */
const BENIGN = new Set(["too_large", "invalid_arguments", "conflict", "busy"]);
const NO_CHANGE = encode(Y.encodeStateAsUpdate(new Y.Doc()));

/**
 * One paste through the session's single native command owner: it settles input, drains the
 * queue, captures the state vector afterward and applies the authoritative response itself.
 * An image or an empty pasteboard changes nothing; the native owner decides which.
 */
export const createClipboardPaste =
  (
    native: Pick<ReturnType<typeof createProjectNative>, "mutate">,
    identity: { project_id: string; client_id: string },
    getHistory: () => StudioHistoryState,
  ) =>
  async (at?: { x: number; y: number }): Promise<PasteOutcome> => {
    let outcome: PasteOutcome = "refused";
    const unchanged = () => ({ update: NO_CHANGE, history: getHistory() });
    const result = await native.mutate(async (vector) => {
      try {
        const reply = await studioClipboardPaste({ ...identity, state_vector: vector, ...(at ? { at } : {}) });
        if (reply.kind !== "scene") {
          outcome = reply.kind;
          return unchanged();
        }
        outcome = "scene";
        return reply;
      } catch (reason) {
        if (!BENIGN.has((reason as { code?: string } | null)?.code ?? "")) throw reason;
        return unchanged();
      }
    });
    return result ? outcome : "refused";
  };
