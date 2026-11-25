import * as Y from "yjs";
import { isProjectEmpty, projectDocFrom } from "@exec-studio/sync";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { studioProjectOpen, studioProjectClose, studioProjectEdit, studioProjectResolveConflict } from "../../../platform/tauri/studio/projects.js";
import { isServiceError } from "../../../platform/tauri/client.js";
import type { StudioProjectEdit } from "../../../platform/tauri/studio/contracts.js";
import type { StudioProjectView } from "../model/project-view.js";
import type { CanvasTabChange } from "../model/contracts.js";
import { canvasDiskConflict } from "../model/disk-conflict.js";
import { applyAuthoritativeUpdate } from "./authoritative-update.js";
import { createPersonHistory, createSessionPush } from "./session-push.js";
import { createClipboardPaste } from "./session-clipboard.js";
import type { createSessionReplica as CreateSessionReplica } from "./session-replica.js";
import { createSessionMedia, type ProjectSessionMediaOptions } from "./session-media.js";
import { createProjectHistory, EMPTY_HISTORY } from "./project-history.js";
import { createProjectQueue } from "./project-queue.js";
import { createProjectInputOwner } from "./project-input-owner.js";
import { createProjectNative } from "./project-native.js";
import { createProjectLifecycle, singleFlight } from "./project-lifecycle.js";
import { sessionEventHandlers } from "./session-events.js";
import { createSessionHost } from "./session-host.js";
import { subscribeProjectEvents } from "./project-subscriptions.js";
import { encode, decode } from "./project-bytes.js";
import { closeNativeClient, createOpenIdentity } from "./project-open-identity.js";
import { createSessionOpeningObservation } from "./session-opening-observation.js";
import { createSessionRetirement } from "./session-retirement.js";

/** Private session assembly; one document, queue and native command owner. */
export function createProjectSession(
  tab: CanvasWorkspaceTab,
  onTabChange: (change: CanvasTabChange) => void,
  options?: { readonly media?: ProjectSessionMediaOptions; readonly beforeReplica?: () => Promise<void> },
) {
  const clientId = crypto.randomUUID();
  const listeners = new Set<() => void>();
  const openingObservation = createSessionOpeningObservation();
  let epoch = 0;
  let disposed = false;
  let unsafe = false;
  let cleanup = false; // paused for bounded cleanup: only drain and close
  let discarding = false;
  let stale = true; // until an authoritative open succeeds, and after a lost host
  let started: Promise<void> | null = null;
  let project = projectDocFrom(new Y.Doc());
  let replica: ReturnType<typeof CreateSessionReplica> | null = null;
  let subscriptions: ReturnType<typeof subscribeProjectEvents> | null = null;
  let view: StudioProjectView = {
    state: "loading",
    project: null,
    editor: null,
    clientId,
    canEdit: false,
    history: EMPTY_HISTORY,
    saveError: null,
    diskConflict: null,
    retry: () => (cleanup ? Promise.resolve() : recover()),
    resolveConflict: async (choice) => {
      if (cleanup) return;
      await studioProjectResolveConflict({ project_id: tab.projectId, choice });
      await recover();
    },
  };
  const live = () => !disposed;
  const isCurrent = () => live() && !cleanup && view.state === "ready";
  const media = createSessionMedia(options?.media, {
    projectId: tab.projectId,
    getProject: () => project,
    getEditor: () => replica?.editor ?? null,
    getEpoch: () => epoch,
    isCurrent,
  });
  // Native granted view-only access: no person edit, import, paste or undo is ever admitted.
  const readOnly = tab.readOnly === true;
  const getCanEdit = () =>
    !readOnly && live() && !cleanup && view.state === "ready" && !native.pending && !queue.paused && !unsafe;
  function publish() {
    view = {
      ...view,
      project: replica?.project ?? null,
      editor: replica?.editor ?? null,
      canEdit: getCanEdit(),
    };
    for (const listener of [...listeners]) listener();
  }
  const setView = (patch: Partial<StudioProjectView>) => {
    view = { ...view, ...patch };
    publish();
  };
  function fail(reason: unknown) {
    openingObservation.clear();
    stale = true;
    const missing = identity.confirmedForeignOnly || (isServiceError(reason) && reason.code === "studio_project_missing");
    setView({ state: missing ? "missing" : "failed" });
  }
  const input = createProjectInputOwner(live);
  const history = createProjectHistory(
    () => epoch,
    (state) => setView({ history: state }),
  );
  const queue = createProjectQueue({
    isLive: live,
    getEpoch: () => epoch,
    push: createSessionPush(tab.projectId, clientId),
    onHistory: (state) => history.accept(state, epoch),
    onChange: publish,
    onFailure: fail,
  });
  const apply = (update: string) => {
    if (replica) applyAuthoritativeUpdate(replica, decode(update));
    else Y.applyUpdate(project.doc, decode(update));
    const title = project.meta.get("title");
    if (typeof title === "string" && title.trim()) onTabChange({ tabId: tab.id, title: title.trim() });
  };
  const native = createProjectNative({
    getEpoch: () => epoch,
    isLive: live,
    getCanEdit,
    settle: input.settle,
    drain: queue.drain,
    getProject: () => replica?.project ?? null,
    apply,
    history: (state, captured) => history.accept(state, captured),
    fail,
    publish,
  });
  const nativeIdentity = { project_id: tab.projectId, client_id: clientId };
  const identity = createOpenIdentity({ tabProjectId: tab.projectId, clientId, close: studioProjectClose });
  const nativeArgs = (state_vector: string) => ({ ...nativeIdentity, state_vector });
  const personHistory = createPersonHistory(native, nativeIdentity);
  /** The host restarted or failed: fence the old epoch, keep the replica and its admitted bytes. */
  function hostLost(next: "reconnecting" | "failed") {
    openingObservation.clear();
    epoch++;
    stale = true;
    subscriptions?.retire();
    subscriptions = null;
    setView({ state: next });
  }
  async function open() {
    const observation = openingObservation.begin();
    const retiredNative = native.pending;
    const retiredDrain = queue.pendingDrain;
    const captured = ++epoch;
    const current = () => live() && captured === epoch;
    subscriptions?.retire();
    history.begin(captured);
    setView({ state: replica ? "reconnecting" : "loading" });
    await Promise.allSettled([retiredNative, retiredDrain]); // a retired epoch's late native commit: await its finite call, never replay it
    if (!current()) return;
    if (unsafe) {
      input.retire();
      media.detach();
      replica?.dispose();
      replica = null;
      project = projectDocFrom(new Y.Doc());
    }
    subscriptions = subscribeProjectEvents({
      projectId: tab.projectId,
      clientId,
      isCurrent: current,
      ...sessionEventHandlers({ epoch: captured, apply, history: (s, e) => history.accept(s, e), update: setView }),
    });
    try {
      await Promise.all([host.ensure(), subscriptions.ready]);
      if (!current()) return;
      await identity.beforeOpen(); // settles a pending foreign client once; a failure refuses this open
      if (!current()) return; // the delayed cleanup may outlive this epoch or the session
      observation?.mark();
      const result = await studioProjectOpen({
        thread_id: tab.threadId,
        slug: tab.slug,
        client_id: clientId,
        ...(tab.draft ? { draft: true } : {}),
        ...(tab.surface === "editor" ? { editor_project_id: tab.projectId } : {}),
        ...(replica && !unsafe
          ? { state_vector: encode(Y.encodeStateVector(project.doc)) }
          : {}),
      });
      if (!(await identity.verify(result.projectId))) { // before the epoch check: a stale reply owns its client
        if (current()) throw new Error("Canvas project mismatch");
        return;
      }
      if (!current()) return;
      observation?.mark();
      apply(result.update);
      observation?.mark();
      if (!replica) {
        const [{ createSessionReplica }] = await Promise.all([import("./session-replica.js"), options?.beforeReplica?.()]);
        if (!current()) return;
        replica = createSessionReplica(project, {
          clientId,
          pageId: tab.pageId,
          isLive: isCurrent,
          history: () => view.history,
          getViewportSize: input.viewportSize,
          settleInput: input.settle,
          queue: readOnly ? { admit: () => false, drain: queue.drain } : queue,
          onRefused: () => {
            unsafe = true;
            fail(new Error("Canvas capacity reached"));
          },
          onFailure: fail,
          undo: () => personHistory("undo"),
          redo: () => personHistory("redo"),
        }, media);
        media.attach();
      }
      observation?.mark();
      history.seed(result.history, captured);
      view = { ...view, diskConflict: canvasDiskConflict(result.conflict) };
      for (const commit of queue.retained())
        Y.applyUpdate(project.doc, commit.update);
      await queue.drain();
      if (!current()) return;
      unsafe = false;
      stale = false;
      view = { ...view, state: "ready" };
      observation?.complete();
      publish();
    } catch (reason) {
      if (current()) fail(reason);
      throw reason;
    }
  }
  const opening = singleFlight(open);
  const recover = () => (live() ? opening.run() : Promise.resolve());
  const host = createSessionHost({
    isLive: () => live() && !cleanup,
    canRecover: () => live() && !cleanup && stale && view.state === "reconnecting",
    pendingOpen: () => opening.pending,
    recover,
    reconnecting: () => hostLost("reconnecting"),
    failed: () => hostLost("failed"),
  });
  const lifecycle = createProjectLifecycle({
    isLive: live,
    getEditor: () => replica?.editor ?? null,
    settleInput: input.settle,
    getOpening: () => opening.pending,
    getNativePending: () => native.pending,
    getPendingDrain: () => queue.pendingDrain,
    drain: queue.drain,
    needsRecovery: () => replica !== null && (unsafe || stale) && !identity.confirmedForeignOnly,
    isSettled: () =>
      started === null ||
      (live() && !cleanup && view.state === "ready" && !stale && !unsafe && !native.pending),
    recover,
    closeNative: () => closeNativeClient({ release: identity.release, close: () => studioProjectClose(nativeIdentity),
      owned: () => started !== null && !identity.confirmedForeignOnly }),
  });
  const retirement = createSessionRetirement({
    isLive: live, isPaused: () => cleanup, settle: lifecycle.settleLive,
    markUnsafe: () => { unsafe = true; },
    fence: (retired) => { epoch++; if (retired) disposed = true; else cleanup = true; },
    disconnect: () => {
      openingObservation.clear();
      media.detach();
      subscriptions?.retire();
      subscriptions = null;
      host.retire();
      input.retire();
    },
    dispose: () => {
      queue.dispose();
      if (replica) replica.dispose();
      else project.doc.destroy();
      replica = null;
    },
    publish: () => setView({ state: "failed" }),
  });
  return {
    getSnapshot: () => view,
    getOpeningStages: openingObservation.get,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getCanEdit,
    /** False until the canvas is loaded: an unknown canvas is never treated as empty. */
    isEmpty: () => (replica ? isProjectEmpty(replica.project) : false),
    isCurrent,
    registerInput: input.registerInput,
    getViewportSize: input.viewportSize,
    start() {
      return (started ??= recover());
    },
    edit: async (edit: StudioProjectEdit): Promise<boolean> => Boolean(await native.mutate((vector) => studioProjectEdit({ ...nativeArgs(vector), edit }))),
    pasteClipboard: createClipboardPaste(native, nativeIdentity, () => view.history),
    settle: lifecycle.settle,
    close: () => discarding ? lifecycle.discard() : lifecycle.close(),
    discard() { discarding = true; retirement.pause({ discard: true }); return lifecycle.discard(); },
    /** Same-account thread replacement: bounded bytes and client stay owned. */
    pauseForCleanup: () => retirement.pause(),
    retire: retirement.retire,
  };
}
export type StudioSession = ReturnType<typeof createProjectSession>;
