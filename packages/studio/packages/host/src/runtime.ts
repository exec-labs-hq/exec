import * as Y from "yjs";
import { disposeHeadlessRenderer } from "@exec-studio/core/io/formats/raster";
import { Projects } from "./projects";
import { parseArgs } from "./protocol";
import { configureFonts, installFonts } from "./fonts";
import type { FontSetArgs } from "./font-schema";
import { HostError } from "./errors";
import type { HostEvent } from "./session";
import { editProject } from "./ops/project";
import { dispatchIsolatedProjectOp, dispatchProjectAdmission, drainIsolatedProjectOps } from "./ops/project-admission";
import { pushSync } from "./ops/sync";
import { beginRun, endRun } from "./ops/run";
import { undoRun } from "./ops/generation";
import { dispatchGeneration } from "./ops/generation-dispatch";
import { dispatchTimeline } from "./ops/timeline";
import { dispatchMotion3D } from "./ops/motion3d-ops";
import { registerMedia, placeMedia, missingMedia, loadMedia } from "./ops/media";
import { changed, resolveConflict } from "./ops/files";
import { executeDiscovery, executeTool, executeTools } from "./tool-execution";
import { conflictState } from "./admission";
import { personUndo } from "./ops/history";
import { exportCode } from "./ops/export-code";
import { exportFig } from "./ops/export-fig";
import { importFig } from "./ops/import-fig";
import { replaceMedia } from "./ops/media-replace";
import { fillMedia } from "./ops/media-fill";
import { duplicateProject } from "./ops/duplicate";
import { VideoPackageJobs } from "./ops/package-video";
import { copyClipboard, prepareClipboard, commitClipboard } from "./ops/clipboard";
import { readSelection } from "./ops/selection";
import { requireSessionAccess } from "./read-only";
import { dispatchDrawing, isDrawingTool } from "./ops/drawing/dispatch";
import { renderDrawingScreenshot, type ScreenshotArgs } from "./ops/drawing/screenshot";
import type { NativeTarget } from "./native-target";

export class HostRuntime {
  readonly projects: Projects;
  private tail: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private readonly videoPackages = new VideoPackageJobs();
  private stopping = false;
  constructor(options: { emit: (event: HostEvent) => void }) {
    configureFonts();
    this.projects = new Projects(options.emit);
  }
  dispatch(op: string, input: unknown, deadlineMs = 30000): Promise<unknown> {
    if (this.stopping)
      return Promise.reject(new HostError("unavailable", "Canvas is closing."));
    if (this.queued >= 128)
      return Promise.reject(new HostError("busy", "Canvas has too many pending operations."));
    let args: Record<string, unknown>;
    try {
      args = parseArgs(op, input);
    } catch (error) {
      return Promise.reject(error);
    }
    this.queued++;
    const deadline = Date.now() + deadlineMs;
    const isolated = dispatchIsolatedProjectOp(op, args, deadline, () => this.stopping);
    if (isolated) return isolated.finally(() => { this.queued--; });
    if (op === "preview.render" || op === "project.unload" || op === "project.packageVideo") {
      const admitted = this.tail.then(async () => {
        if (Date.now() > deadline)
          throw new HostError("timeout", "Canvas operation timed out.");
        if (op === "preview.render") {
          const target = this.projects.get(args.projectId as string);
          requireSessionAccess(target, op);
          return { future: target.preview.flush() };
        }
        if (op === "project.packageVideo") {
          const session = this.projects.get(args.projectId as string);
          requireSessionAccess(session, op);
          return this.videoPackages.begin(session, args as unknown as Parameters<VideoPackageJobs["begin"]>[1], deadline, () => this.stopping);
        }
        return this.projects.beginUnload(
          args.projectId as string,
          args.discard === true,
          args.projectDir as string | undefined, args.requireEmpty === true,
        );
      });
      this.tail = admitted.then(() => undefined, () => undefined);
      return admitted.then(({ future }) => future.then((value) => op === "project.packageVideo" ? value : {})).finally(() => { this.queued--; });
    }
    const next = this.tail.then(async () => {
      try {
        if (Date.now() > deadline)
          throw new HostError("timeout", "Canvas operation timed out.");
        const session =
          typeof args.projectId === "string"
            ? this.projects.get(args.projectId)
            : undefined;
        if (session) {
          session.requestDeadline = deadline;
          session.activeOperations += 1;
        }
        try {
          return await this.perform(op, args, deadline);
        } finally {
          if (session) {
            session.activeOperations = Math.max(0, session.activeOperations - 1);
            session.requestDeadline = Infinity;
            // Every Doc change is serialized through here, so deleted pages release viewports in one place.
            if (session.viewports.size)
              session.viewports.prune((id) => session.editor.graph.getNode(id)?.type === "CANVAS");
          }
        }
      } finally {
        this.queued--;
      }
    });
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }
  unloadIdle(now = Date.now()): Promise<void> {
    if (this.stopping) return Promise.resolve();
    const admitted = this.tail.then(async () => {
      if (this.stopping) return [] as Promise<void>[];
      return this.projects.beginUnloadIdle(now);
    });
    this.tail = admitted.then(() => undefined, () => undefined);
    return admitted.then(async (settling) => { await Promise.allSettled(settling); });
  }
  async shutdown() {
    this.stopping = true;
    await Promise.all([this.tail.then(() => this.videoPackages.drain()), drainIsolatedProjectOps()]);
    try {
      await this.projects.shutdown();
    } finally {
      await disposeHeadlessRenderer();
    }
  }
  private async perform(
    op: string,
    args: Record<string, unknown>,
    deadline: number,
  ): Promise<unknown> {
    const projectAdmission = dispatchProjectAdmission(op, args, deadline);
    if (projectAdmission) return projectAdmission;
    if (op === "fonts.set") {
      await installFonts(args as FontSetArgs, () => {
        if (Date.now() > deadline)
          throw new HostError("timeout", "Canvas operation timed out.");
      });
      return {};
    }
    if (op === "host.evict") return { idle: await this.projects.evictAllClean() };
    if (op === "tool.discover")
      return executeDiscovery(args.tool as "tool_catalog" | "tool_schema", args.args as Record<string, unknown>,
        { read: args.allowDrawing === true, write: args.allowDrawingWrites === true, history: args.allowDrawingHistory === true });
    if (op === "project.open") {
      const target = args.nativeTarget as NativeTarget | undefined;
      const session = await this.projects.open(
        args.projectDir as string,
        args.wiringDir as string,
        args.blobDir as string,
        args.clientId as string,
        args.actor as string,
        args.readOnly === true,
        target,
      );
      try {
        const vector = args.stateVector
          ? new Uint8Array(Buffer.from(args.stateVector as string, "base64"))
          : undefined;
        return {
          projectId: session.id,
          title: session.project.meta.get("title"),
          history: session.personHistory.state(args.clientId as string),
          conflict: conflictState(session),
          update: target?.metadataOnly ? "AAA=" : Buffer.from(Y.encodeStateAsUpdate(session.project.doc, vector)).toString("base64"),
        };
      } catch {
        throw new HostError("invalid_arguments", "Canvas state vector is invalid.");
      }
    }
    if (op === "drawing.retire") {
      const actor = args.actor as string;
      if (!actor.startsWith("agent:mcp:")) throw new HostError("invalid_arguments", "Canvas tool actor is invalid.");
      for (const session of this.projects.sessions.values()) session.history.releaseDrawingActor(actor);
      return {};
    }
    const session = this.projects.get(args.projectId as string);
    requireSessionAccess(session, op, args.tool === "read_drawing");
    if (op === "project.duplicate")
      return duplicateProject(session, args as unknown as Parameters<typeof duplicateProject>[1]);
    if (op === "project.close") {
      const clientId = args.clientId as string;
      const actor = session.person(clientId).actor;
      session.personHistory.detach(clientId);
      session.clients.delete(clientId);
      session.history.releaseClient(actor, clientId);
      session.onClientDetached();
      return {};
    }
    if (op === "project.edit")
      return editProject(session, args.clientId as string, args.edit as Record<string, unknown>, args.stateVector as string | undefined);
    if (op === "sync.push")
      return pushSync(session, args.clientId as string, args.update as string, args.origin as { actor: string; runId?: string; label: string });
    if (op === "sync.stateVector")
      return { stateVector: Buffer.from(Y.encodeStateVector(session.project.doc)).toString("base64") };
    if (op === "viewport.report") {
      if (!session.project.pages.toArray().includes(args.pageId as string))
        throw new HostError("not_found", "Canvas page does not exist.");
      const rect = args.rect as { x: number; y: number; width: number; height: number };
      const obstacles = args.obstacles as typeof rect[];
      session.client(args.clientId as string).viewport = {
        pageId: args.pageId as string,
        rect,
        obstacles,
      };
      session.viewports.remember(
        args.pageId as string,
        rect,
        (pageId) => session.editor.graph.getNode(pageId)?.type === "CANVAS",
        obstacles,
      );
      return {};
    }
    if (op === "selection.report") {
      const ids = args.nodeIds as string[];
      if (ids.some((id) => !session.project.nodes.has(id)))
        throw new HostError("not_found", "Canvas node does not exist.");
      session.client(args.clientId as string).selection = ids;
      return {};
    }
    if (op === "selection.read") return readSelection(session);
    if (op === "run.begin")
      return beginRun(session, args.runId as string, args.actor as string, args.pageId as string | undefined);
    if (op === "run.end") return endRun(session, args.runId as string, args.outcome as string);
    if (op === "run.undo") return undoRun(session, args.runId as string);
    if (op === "undo.person" || op === "redo.person")
      return personUndo(session, args.clientId as string, op === "redo.person", args.stateVector as string | undefined);
    if (op === "tool.call") {
      const name = args.tool as string;
      if (isDrawingTool(name)) return dispatchDrawing(session, name, args.args, args.actor as string,
        args.pageId as string | undefined, args.runId as string | undefined, args.expect as "read" | "write" | undefined);
      if (args.tool === "export_image") await loadMedia(session);
      return executeTool(session, name, args.args as Record<string, unknown>, args.actor as string,
        args.runId as string | undefined, args.expect as "read" | "write" | undefined, args.pageId as string | undefined);
    }
    if (op === "tool.batch") {
      const calls = args.calls as { tool: string; args: Record<string, unknown> }[];
      if (calls.some((call) => call.tool === "export_image")) await loadMedia(session);
      return { results: await executeTools(session, calls, args.actor as string, args.runId as string | undefined, undefined, args.pageId as string | undefined) };
    }
    if (op === "media.register") return registerMedia(session, args);
    if (op === "media.place")
      return placeMedia(session, args as unknown as Parameters<typeof placeMedia>[1]);
    if (op === "media.missing") return missingMedia(session);
    if (op === "clipboard.copy")
      return copyClipboard(session, args as Parameters<typeof copyClipboard>[1]);
    if (op === "clipboard.prepare")
      return prepareClipboard(session, args as Parameters<typeof prepareClipboard>[1]);
    if (op === "clipboard.commit")
      return commitClipboard(session, args as Parameters<typeof commitClipboard>[1]);
    if (op === "media.replace")
      return replaceMedia(session, args as unknown as Parameters<typeof replaceMedia>[1]);
    if (op === "media.fill")
      return fillMedia(session, args as unknown as Parameters<typeof fillMedia>[1]);
    if (op.startsWith("generation.")) return dispatchGeneration(session, op, args);
    if (op.startsWith("timeline.")) return dispatchTimeline(session, op, args);
    if (op.startsWith("motion3d.")) return dispatchMotion3D(session, op, args);
    if (op === "files.changed") return changed(session, args.paths as string[]);
    if (op === "files.resolve") return resolveConflict(session, args.choice as string);
    if (op === "screenshot" || op === "export.png")
      return renderDrawingScreenshot(session, args as ScreenshotArgs);
    if (op === "export.code")
      return exportCode(session, args as unknown as Parameters<typeof exportCode>[1]);
    if (op === "export.fig")
      return exportFig(session, args as unknown as Parameters<typeof exportFig>[1]);
    if (op === "import.fig")
      return importFig(session, args as unknown as Parameters<typeof importFig>[1]);
    throw new HostError("invalid_arguments", "Unknown canvas operation.");
  }
}
