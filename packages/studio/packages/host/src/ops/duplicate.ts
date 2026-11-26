import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { computeImageHash } from "@exec-studio/scene-graph";
import { computeAllLayouts } from "@exec-studio/core/layout";
import { projectDocFrom } from "@exec-studio/sync";
import { mediaRelativePath, writeGenerations, writeProject } from "@exec-studio/project";
import { readBytes } from "@exec-studio/project/files";
import { screenshot } from "@exec-studio/tools";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { validateDocument } from "../document-validation";
import { DuplicateStage } from "../duplicate-stage";
import { MAX_MEDIA_FILE_BYTES } from "../media-limits";
import { writePreview } from "../preview";
import { forEachNodeImageHash, mediaKindOf } from "./media";
import { copyTimelineBlobsOnDuplicate } from "./timeline";
import { logWarn } from "../log";

export async function duplicateProject(
  session: ProjectSession,
  args: {
    clientId: string;
    projectDir: string;
    wiringDir: string;
    slug: string;
    title: string;
    stageLease: { token: string };
  },
) {
  session.client(args.clientId);
  const stage = await DuplicateStage.capture(
    args.projectDir,
    args.stageLease.token,
    () => session.assertLive(),
  );
  const snapshot = projectDocFrom(new Y.Doc());
  try {
    await session.textOperation(async () => {
      session.binding.flush();
      if (
        session.conflicts.length ||
        session.mergeConflicts.length ||
        (await session.changedFiles()).length
      )
        throw new HostError(
          "conflict",
          "Resolve the canvas file changes before duplicating.",
        );
      if (
        [...session.runs.values()].some((run) => run.phase === "running") ||
        [...session.project.generations.values()].some((record) =>
          ["pending", "running"].includes(String(record.get("state"))),
        )
      )
        throw new HostError(
          "busy",
          "Wait for this canvas to finish working before duplicating.",
        );
      session.assertLive();
      Y.applyUpdate(snapshot.doc, Y.encodeStateAsUpdate(session.project.doc));
    });
    const projectId = `cp_${randomUUID()}`;
    const at = new Date().toISOString();
    snapshot.doc.transact(() => {
      snapshot.meta.set("id", projectId);
      snapshot.meta.set("title", args.title);
      snapshot.meta.set("createdAt", at);
      snapshot.meta.set("updatedAt", at);
    });
    const graph = validateDocument(snapshot);
    for (const [hash, record] of snapshot.media) {
      await stage.check();
      const file = mediaRelativePath(hash, String(record.get("ext")));
      if (mediaKindOf(record) !== "image") {
        const expectedBytes = Number(record.get("bytes"));
        await stage.copyMediaStream(session.dir, file, expectedBytes, hash);
        continue;
      }
      const bytes = await readBytes(session.dir, file, MAX_MEDIA_FILE_BYTES, true);
      if (
        !bytes ||
        bytes.length !== record.get("bytes") ||
        computeImageHash(bytes) !== hash
      )
        throw new HostError(
          "invalid_arguments",
          "A canvas image is missing or changed.",
        );
      await stage.writeMedia(file, bytes);
    }
    await copyTimelineBlobsOnDuplicate(session, snapshot, stage);
    await writeProject(stage.dir, snapshot, {
      beforeWrite: () => stage.check(),
    });
    await stage.check();
    // Native owns this operation's private wiring stage until content publication succeeds.
    await writeGenerations(args.wiringDir, snapshot);
    // The thumbnail is derived. Its renderer cannot invalidate saved project text.
    let preview: Uint8Array | undefined;
    try {
      const pageId = snapshot.pages.get(0);
      const required = new Set<string>();
      for (const node of graph.nodes.values()) {
        if (
          graph.closest(node.id, (ancestor) => ancestor.type === "CANVAS")
            ?.id !== pageId
        )
          continue;
        forEachNodeImageHash(node, (hash) => required.add(hash));
      }
      for (const hash of required) {
        const record = snapshot.media.get(hash);
        if (!record || mediaKindOf(record) !== "image") continue;
        const bytes = await readBytes(
          stage.dir,
          mediaRelativePath(hash, String(record.get("ext"))),
          MAX_MEDIA_FILE_BYTES,
        );
        if (bytes) graph.images.set(hash, bytes);
      }
      computeAllLayouts(graph, pageId);
      const rendered = await screenshot(graph, { pageId, maxSide: 1200 });
      preview = Buffer.from(rendered.png, "base64");
    } catch {
      logWarn("canvas-copy", "Canvas copy preview could not refresh.");
    }
    await stage.check();
    if (preview) {
      try {
        await writePreview(stage.dir, preview);
      } catch {
        logWarn("canvas-copy", "Canvas copy preview could not save.");
      }
    }
    await stage.check();
    return { projectId, slug: args.slug };
  } finally {
    snapshot.doc.destroy();
  }
}
