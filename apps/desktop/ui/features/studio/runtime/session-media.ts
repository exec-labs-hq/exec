import type { Editor, EditorOptions } from "@exec-studio/core/editor";
import type { ProjectDoc } from "@exec-studio/sync";
import type { MediaHydrationAttachment, MediaHydrationOwner } from "../model/media-contracts.js";
import { snapshotMediaRecord } from "../model/media-policy.js";

/** The one optional third `createProjectSession` parameter; absent means no media owner. */
export interface ProjectSessionMediaOptions {
  readonly media: MediaHydrationOwner;
  /** `props.accountKey` captured by the Provider closure; the string half of `epochs()`. */
  readonly accountKey: string;
}

/** Everything the helper may read from the session; every member is read lazily at call time. */
export interface SessionMediaPorts {
  readonly projectId: string;
  /** The CURRENT replica Doc; the session reassigns `project` after an unsafe rebuild. */
  readonly getProject: () => ProjectDoc;
  /** `replica?.editor ?? null`; null before the replica exists and after it is disposed. */
  readonly getEditor: () => Editor | null;
  /** The session-local `epoch` counter (open / host loss / cleanup / retire). */
  readonly getEpoch: () => number;
  /** The existing session `isCurrent`: live, not paused for cleanup, view.state === "ready". */
  readonly isCurrent: () => boolean;
}

export interface SessionMedia {
  /** Deferred optional editor callbacks for the replica; empty when media is disabled. */
  readonly replicaOptions: Pick<EditorOptions, "onImageDemand" | "imageDemandActive" | "imagePixels" | "imageSize">;
  /** Attach with the REAL replica identities, after the replica exists and before `ready`. Idempotent. */
  attach(): void;
  /** Synchronous fence: `void attachment.detach()` (never rejects), then forget it. Idempotent. */
  detach(): void;
}

const NONE: SessionMedia = { replicaOptions: {}, attach: () => undefined, detach: () => undefined };

export function createSessionMedia(
  options: ProjectSessionMediaOptions | undefined,
  ports: SessionMediaPorts,
): SessionMedia {
  if (!options) return NONE;
  let attachment: MediaHydrationAttachment | null = null;
  const snapshot = (hash: string) => snapshotMediaRecord(hash, ports.getProject().media.get(hash));
  return {
    replicaOptions: {
      onImageDemand: (hash) => attachment?.demand(hash),
      imageDemandActive: () => {
        for (const record of ports.getProject().media.values()) {
          const kind = record.get("kind");
          if (kind === undefined || kind === "image") return true;
        }
        return false;
      },
      imagePixels: (hash) => {
        const record = snapshot(hash);
        return record?.kind === "image" ? record.width * record.height : undefined;
      },
      imageSize: (hash) => {
        const record = snapshot(hash);
        return record?.kind === "image" ? { bytes: record.bytes, pixels: record.width * record.height } : undefined;
      },
    },
    attach() {
      const editor = ports.getEditor();
      if (attachment || !editor) return;
      attachment = options.media.attach({
        projectId: ports.projectId,
        media: snapshot,
        images: () => ports.getEditor()?.graph.images ?? editor.graph.images,
        graph: () => ports.getEditor()?.graph ?? editor.graph,
        doc: ports.getProject,
        editor: () => ports.getEditor() ?? editor,
        epochs: () => ({ account: options.accountKey, open: ports.getEpoch() }),
        isCurrent: ports.isCurrent,
        renderers: () => ports.getEditor()?.canvasRenderers ?? [],
        requestRender: () => ports.getEditor()?.requestRender(),
      });
    },
    detach() {
      const current = attachment;
      attachment = null;
      if (current) void current.detach();
    },
  };
}
