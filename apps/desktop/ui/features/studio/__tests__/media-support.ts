import { vi } from "vitest";
import * as Y from "yjs";
import { createEditor } from "@exec-studio/core/editor";
import { computeImageHash } from "@exec-studio/scene-graph/images";
import { createProjectDoc } from "@exec-studio/sync";
import { createMediaHydration } from "../runtime/media-hydration.js";
import type { ReplicaMediaPorts } from "../model/media-contracts.js";

/** A real 1x1 PNG; its hash is computed by the production hash, never invented. */
export const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);
export const HASH = computeImageHash(PNG);
export const PROJECT = "cp_11111111-2222-3333-4444-555555555555";

export function record(hash: string, bytes: number, extra: Record<string, unknown> = {}) {
  return new Y.Map<unknown>(Object.entries({
    hash, ext: "png", mime: "image/png", bytes, width: 1, height: 1, source: "imported", ...extra,
  }));
}

/** Serves `body` honoring the Range header; the only fake is the platform `fetch`. */
export function serve(body: Uint8Array = PNG, total = body.length) {
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const range = /bytes=(\d+)-(\d+)/.exec(String((init?.headers as Record<string, string>).Range));
    if (!range) throw new Error("no range");
    const start = Number(range[1]), end = Number(range[2]);
    const part = body.slice(start, end + 1);
    return new Response(part, {
      status: 206,
      headers: { "Content-Range": `bytes ${start}-${end}/${total}`, "Content-Length": String(part.length) },
    });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

/** A fetch that never answers but rejects when its signal aborts. */
export function hang() {
  return vi.fn((_url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

export const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((done) => setTimeout(done, 0)); };

export function replica(fetchImpl: typeof fetch = serve(), hashes: Array<[string, number]> = [[HASH, PNG.length]]) {
  const editor = createEditor();
  const project = createProjectDoc({ id: PROJECT, title: "Media" });
  for (const [hash, bytes] of hashes) project.media.set(hash, record(hash, bytes));
  const state = { current: true, open: 1, account: "user_1" };
  const invalidated = vi.fn();
  const requested = vi.fn();
  const ports: ReplicaMediaPorts = {
    projectId: PROJECT,
    media: (hash) => {
      const entry = project.media.get(hash);
      if (!entry) return undefined;
      const rawKind = entry.get("kind");
      const kind = rawKind === "video" || rawKind === "audio" ? rawKind : "image";
      const rawSource = String(entry.get("source"));
      const source = rawSource === "generated" || rawSource === "derived" ? rawSource : "imported";
      return {
        kind, hash, ext: String(entry.get("ext")), mime: String(entry.get("mime")), bytes: Number(entry.get("bytes")),
        width: Number(entry.get("width") ?? 0), height: Number(entry.get("height") ?? 0), source,
      };
    },
    images: () => editor.graph.images,
    graph: () => editor.graph,
    doc: () => project,
    editor: () => editor,
    epochs: () => ({ account: state.account, open: state.open }),
    isCurrent: () => state.current,
    renderers: () => [{ invalidateAllPictures: invalidated }],
    requestRender: requested,
  };
  const owner = createMediaHydration({ fetch: fetchImpl });
  const attachment = owner.attach(ports);
  return {
    editor, project, owner, attachment, ports, state, invalidated, requested,
    close: async () => { await owner.dispose(); editor.dispose(); project.doc.destroy(); },
  };
}
