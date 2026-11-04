import { createEditor, type Editor } from "@exec-studio/core/editor/create";
import type { FigmaAPI } from "@exec-studio/core/figma-api";
import { ViewportMemory, type ViewportSnapshot } from "./ops/viewport-memory";
import { writeGenerations, writeProject } from "@exec-studio/project";
import { hashBytes, readBytes } from "@exec-studio/project/files";
import {
  bindProjectGraph,
  createOrigin,
  UndoHistory,
  LeaseTable,
  type ProjectBinding,
  type ProjectDoc,
  type Origin,
} from "@exec-studio/sync";
import { createHeadlessFigma } from "@exec-studio/tools";
import { Autosave } from "./autosave";
import { saveCache } from "./cache";
import { HostError } from "./errors";
import { HostHistory } from "./history";
import { conflictState } from "./admission";
import { CoalescedWriter } from "./coalesced-writer";
import { RunReservations } from "./run-reservations";
import { PreviewJob } from "./preview-job";
import { renderPreview } from "./preview-render";
import { ValidatedSessionDocument } from "./validated-session-document";
import { fitStaleGroups } from "./fit-stale-groups";
import type { Run } from "./session-types";
import { closeSession } from "./session-close";
export type { Run } from "./session-types";
export { loadSession } from "./session-load";
export interface HostEvent {
  t: "evt";
  name: string;
  data: Record<string, unknown>;
}
export interface Client {
  actor?: string;
  viewport?: ViewportSnapshot & { pageId: string };
  selection: string[];
}
export class ProjectSession {
  readonly project: ProjectDoc;
  readonly id: string;
  readonly editor: Editor;
  readonly figma: FigmaAPI;
  readonly binding: ProjectBinding;
  readonly history: UndoHistory;
  readonly personHistory: HostHistory;
  readonly leases: LeaseTable;
  readonly reservations: RunReservations;
  readonly autosave: Autosave;
  readonly preview: PreviewJob;
  readonly clients = new Map<string, Client>();
  readonly runs = new Map<string, Run>();
  /** Last validated viewport per page for headless placement; session-only, at most 1,000. */
  readonly viewports = new ViewportMemory();
  requestDeadline = Infinity;
  lastAccess = Date.now();
  fileHashes: Record<string, string>;
  conflicts: string[] = [];
  mergeConflicts: { pageId: string; file: string }[] = [];
  private readonly updated: (update: Uint8Array, origin: unknown) => void;
  private readonly cacheWriter: CoalescedWriter;
  private textWrites: Promise<void> = Promise.resolve();
  private disposing?: Promise<void>;
  private disposed = false;
  private syncEcho?: Origin;
  constructor(
    admission: ValidatedSessionDocument,
    readonly dir: string,
    /** Exec's private folder for this canvas: generation records and the recovery copy. */
    readonly wiringDir: string,
    readonly blobDir: string,
    fileHashes: Record<string, string>,
    readonly emit: (event: HostEvent) => void,
    readonly readOnly = false,
  ) {
    const { project, graph } = ValidatedSessionDocument.consume(admission);
    this.project = project;
    this.id = String(project.meta.get("id"));
    this.fileHashes = fileHashes;
    this.cacheWriter = new CoalescedWriter(() =>
      saveCache(this.wiringDir, this.project, this.fileHashes),
    );
    this.editor = createEditor({
      graph,
      skipInitialGraphSetup: true,
    });
    this.editor.subscribeToGraph();
    this.figma = createHeadlessFigma(this.editor.graph);
    this.binding = bindProjectGraph(project, this.editor, () =>
      createOrigin({ actor: "system:engine", label: "Update canvas" }),
      { reuseImportedGraph: true },
    );
    this.history = new UndoHistory(project, {
      acceptOrigin: (origin) => {
        if (origin.actor.startsWith("person:")) {
          return (
            origin.clientId !== undefined &&
            this.clients.get(origin.clientId)?.actor === origin.actor
          );
        }
        return (
          origin.runId !== undefined &&
          this.runs.get(origin.runId)?.actor === origin.actor
        );
      },
    });
    this.personHistory = new HostHistory(this);
    this.leases = new LeaseTable({
      contains: (scope, nodeId) => {
        const parent = "page" in scope ? scope.page : scope.node;
        return Boolean(
          this.editor.graph.closest(nodeId, (node) => node.id === parent),
        );
      },
      onPersonEdit: (lease) =>
        this.event("run.changed", {
          runId: lease.actor.slice(6),
          phase: "settling",
        }),
    });
    this.reservations = new RunReservations(this);
    this.preview = new PreviewJob(async () => { if (!this.readOnly) await renderPreview(this); });
    this.autosave = new Autosave(
      () => this.save(),
      () =>
        this.event("project.saveFailed", {
          message: "The canvas could not save. Try again.",
        }),
    );
    if (this.readOnly) this.autosave.stop();
    this.updated = (update, rawOrigin) => {
      const origin =
        rawOrigin && typeof rawOrigin === "object" && "actor" in rawOrigin
          ? (rawOrigin as Origin)
          : createOrigin({ actor: "system:history", label: "Update history" });
      this.autosave.changed();
      this.lastAccess = Date.now();
      this.event("sync.update", {
        update: Buffer.from(update).toString("base64"),
        origin,
        ...(rawOrigin === this.syncEcho && origin.clientId
          ? { clientId: origin.clientId }
          : {}),
      });
      void this.cache().catch(() =>
        this.event("project.saveFailed", {
          message: "The canvas recovery copy could not save.",
        }),
      );
    };
    // Heal before the listener and any client exist; the file is rewritten by the next edit.
    this.binding.transact(createOrigin({ actor: "system:repair", label: "Fit groups" }), () =>
      fitStaleGroups(this.editor.graph),
    );
    project.doc.on("update", this.updated);
  }
  event(name: string, data: Record<string, unknown>) {
    this.emit({ t: "evt", name, data: { projectId: this.id, ...data } });
  }
  withSyncEcho(origin: Origin, effect: () => void): void {
    const previous = this.syncEcho;
    this.syncEcho = origin;
    try {
      effect();
    } finally {
      this.syncEcho = previous;
    }
  }
  assertLive() {
    if (Date.now() > this.requestDeadline)
      throw new HostError("timeout", "Canvas operation timed out.");
  }
  client(id: string): Client {
    const client = this.clients.get(id);
    if (!client)
      throw new HostError("not_found", "The canvas client is not open.");
    return client;
  }
  person(clientId: string, actor?: string): Origin {
    const client = this.client(clientId);
    if (
      actor &&
      (!actor.startsWith("person:") || (client.actor && client.actor !== actor))
    )
      throw new HostError("invalid_arguments", "Canvas actor is invalid.");
    if (actor) client.actor = actor;
    return createOrigin({
      actor: client.actor ?? `person:${clientId}`,
      clientId,
      label: "Edit canvas",
    });
  }
  async changedFiles(): Promise<string[]> {
    const changed: string[] = [];
    for (const [file, hash] of Object.entries(this.fileHashes)) {
      const bytes = await readBytes(this.dir, file, 32 * 1024 * 1024, true);
      if (!bytes || hashBytes(bytes) !== hash) changed.push(file);
    }
    return changed;
  }
  async cache() {
    if (this.readOnly) return;
    this.binding.flush();
    await this.cacheWriter.request();
  }
  textOperation<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.textWrites.then(operation);
    this.textWrites = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  save(force = false) {
    return this.textOperation(() => this.writeText(force));
  }
  private async writeText(force: boolean) {
    if (this.readOnly) throw new HostError("read_only", "This canvas is read only.");
    this.binding.flush();
    const changed = force ? [] : await this.changedFiles();
    if (changed.length) {
      this.conflicts = changed;
      this.autosave.paused = true;
      this.event("project.conflict", { conflict: conflictState(this) });
      throw new HostError(
        "conflict",
        "Canvas files changed while you were editing.",
      );
    }
    const result = await writeProject(this.dir, this.project, {
      overwriteConflictPages: force
        ? this.mergeConflicts.map((item) => item.pageId)
        : [],
    });
    this.fileHashes = result.fileHashes;
    // After the content, which is the canvas itself; a failure here still reports the save as failed.
    await writeGenerations(this.wiringDir, this.project);
    await this.cache();
    this.event("project.saved", {
      at: new Date().toISOString(),
      fileHashes: this.fileHashes,
    });
    this.preview.schedule();
  }
  dispose(discard = false): Promise<void> {
    if (this.disposing) {
      // A save failure still completes teardown. Explicit discard may release that closed session.
      return discard ? this.disposing.catch((error) => { if (!this.disposed) throw error; }) : this.disposing;
    }
    return (this.disposing = closeSession({
      autosave: this.autosave,
      preview: this.preview,
      settleText: () => this.textWrites,
      settleCache: () => this.cacheWriter.settle(),
      cache: () => this.cache(),
      destroy: () => {
        this.reservations.stop();
        this.project.doc.off("update", this.updated);
        this.binding.destroy();
        this.personHistory.destroy();
        this.history.destroy();
        this.editor.dispose();
        this.project.doc.destroy();
        this.disposed = true;
      },
    }, discard || this.readOnly));
  }
}
