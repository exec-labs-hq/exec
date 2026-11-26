import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { on } from "../../../platform/tauri/events.js";
import type { CanvasTabChange } from "../model/contracts.js";
import type { StudioSession } from "./project-session.js";
import { createReadinessSlot, type ReadinessSlot } from "./readiness-slot.js";
import { createEntryCleanup, type Entry } from "./workspace-entries.js";
import { createDraftClosePrompt, type DraftCloseChoice, type DraftCloseRequest } from "./workspace-discard.js";
import { CLOSING_COPY, createDraftLifecycle } from "./workspace-draft.js";
import { createNameRequests } from "./name-requests.js";
import { createNamedSave } from "./workspace-naming.js";
import { createWorkspaceTitles } from "./workspace-titles.js";
import { studioProjectList } from "../../../platform/tauri/studio/projects.js";
import { closeOwnedCanvasTab, createClosingMarks } from './workspace-tab-close.js';
import { clearAllExportActivity } from "./export-activity-bus.js";
import type { StudioWorkspaceOwner } from "./workspace-context.js";
import { projectNoun } from "../model/project-noun.js";

/** Active and cleanup entries share this one bound, like the host's loaded set. */
export const MAX_RETAINED_CANVASES = 12;

export interface RecoveryEntry {
  projectId: string;
  title: string;
  state: "active" | "cleanup" | "closed";
}
export interface OwnerSnapshot {
  /** The open Save or Keep question, if any. */
  draftClose: DraftCloseRequest | null;
  recovery: readonly RecoveryEntry[];
  /** The current lifetime key: a primitive that panes subscribe to through the existing store. */
  lifetimeKey: string;
}
interface Options {
  lifetimeKey: string;
  createSession: (
    tab: CanvasWorkspaceTab,
    onTabChange: (change: CanvasTabChange) => void,
  ) => StudioSession;
  getTabs: () => readonly CanvasWorkspaceTab[];
  onTabChange: (change: CanvasTabChange) => void;
  /** Installs the account font loader; the result removes exactly that one. */
  installFonts: (isCurrent: () => boolean) => () => void;
}
export type WorkspaceOwner = Omit<StudioWorkspaceOwner, "getSnapshot"> & {
  answerDraftClose: (choice: DraftCloseChoice) => void;
  mount: () => () => void;
  advance: (lifetimeKey: string) => void;
  getSnapshot: () => OwnerSnapshot;
};

/** One account-scoped map owns active and paused-cleanup canvases. */
export function createWorkspaceOwner(options: Options): WorkspaceOwner {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let lifetime = options.lifetimeKey;
  let retired = false;
  let nativeRetired = false;
  let retirement: (() => void) | null = null;
  let uninstallFonts: (() => void) | null = null;
  let snapshot: OwnerSnapshot = { draftClose: null, recovery: [], lifetimeKey: lifetime };
  // One readiness slot: waiting before the first mount, then registering, bound or failed.
  let slot: ReadinessSlot = createReadinessSlot();
  let generation = 0; // advanced by every mount and every cleanup
  let mounted = false;
  let stop: (() => void) | null = null;
  /** One attempt for `target`; only the current generation and slot may bind or fail it, a stale success only unsubscribes. */
  function register(target: ReadinessSlot) {
    const mine = generation;
    target.state = "registering";
    void on("studio://retired", () => {
      if (mine !== generation || slot !== target) return; // a stale registration's callback cannot retire a newer generation
      nativeRetired = true;
      retire();
    }).then(
      (unsubscribe) => {
        if (mine !== generation || slot !== target) return unsubscribe();
        stop = unsubscribe;
        target.resolve();
      },
      (reason) => {
        if (mine === generation && slot === target) target.reject(reason);
      },
    );
  }
  const prompt = createDraftClosePrompt(() => notify());
  // Every notify publishes the CURRENT lifetime key, so subscribed panes re-render when it changes.
  const notify = () => {
    snapshot = {
      draftClose: prompt.request,
      recovery: [...entries]
        .filter(([, entry]) => entry.failed || entry.state === "closed")
        .map(([projectId, entry]) => ({
          projectId,
          title: entry.title,
          state: entry.state,
        })),
      lifetimeKey: lifetime,
    };
    for (const listener of [...listeners]) listener();
  };
  const active = () => !retired;
  const getTab = (id: string) => options.getTabs().find((tab) => tab.id === id);
  const getEntry = (tab: CanvasWorkspaceTab) => {
    const entry = entries.get(tab.projectId);
    return active() && entry?.state === 'active' && entry.threadId === tab.threadId ? entry : undefined;
  };
  const cleanup = createEntryCleanup({ entries, isRetired: () => retired, notify });
  const closing = createClosingMarks(() => options.getTabs());
  // Account or window teardown: fence first, never settle old-account input.
  const retire = () => {
    if (retired) return;
    retired = true;
    clearAllExportActivity();
    uninstallFonts?.();
    uninstallFonts = null;
    retirement?.();
    const old = [...entries.values()];
    entries.clear();
    titles.clear();
    closing.clear();
    for (const entry of old) entry.session.retire();
    prompt.answer('cancel');
    notify();
  };
  const closeTab = (tabId: string, discard = false) => closeOwnedCanvasTab({
    tab: getTab(tabId), entries, closing,
    isRetired: () => retired, notify,
  }, discard);
  const drafts = createDraftLifecycle({
    getTab,
    closeTab,
    discardTab: (tabId) => closeTab(tabId, true),
    onTabChange: (change) => options.onTabChange(change),
    notify: () => notify(),
    isRetired: () => retired,
  });
  const titles = createWorkspaceTitles({ getTab, getEntry, onTabChange: options.onTabChange,
    canRename: (tab) => !tab.readOnly && !closing.has(tab.projectId) && !drafts.isSealed(tab.projectId),
  });
  const nameRequests = createNameRequests();
  const publishNamed = createNamedSave({
    getTab: titles.getConfirmedTab,
    settleTitle: titles.settle,
    savedTitles: async (tab) => (await studioProjectList({ thread_id: tab.threadId })).projects
      .filter((project) => project.surface === tab.surface).map((project) => project.title),
    publish: drafts.publish,
    requests: nameRequests,
  });
  const lookup = (tab: CanvasWorkspaceTab): StudioSession | null => getEntry(tab)?.session ?? null;
  const isDraftEmpty = (tabId: string) => {
    const tab = getTab(tabId);
    return tab?.draft === true && lookup(tab)?.isEmpty() === true;
  };
  /** Effect-only: refusals are copy, never exceptions; an entry is never rebound to another thread. */
  const admit = (tab: CanvasWorkspaceTab): StudioSession | string => {
    if (retired) return "This tab is unavailable right now. Try again.";
    const pending = drafts.refusal(tab.projectId);
    if (pending) return pending;
    const entry = entries.get(tab.projectId);
    if (entry) {
      if (entry.threadId !== tab.threadId)
        return "This canvas is open in another workspace. Close it there and try again.";
      if (entry.state === "cleanup")
        return "This tab is still closing. Try again in a moment.";
      if (entry.state === "closed")
        return "This tab was closed for a workspace change. Close it and open it again.";
      return entry.session;
    }
    if (entries.size >= MAX_RETAINED_CANVASES)
      return "Close a canvas or video before opening another.";
    // The constructor owns no listener, timer or native call before start(); a throw leaves only unreachable memory.
    let session: StudioSession;
    try {
      session = options.createSession(tab, (change) => titles.confirm(tab, session, change));
    } catch {
      return "This tab is unavailable right now. Try again.";
    }
    const created: Entry = {
      session,
      state: "active",
      title: tab.title,
      threadId: tab.threadId,
      failed: false,
      retain: false,
    };
    closing.clear(tab.projectId);
    entries.set(tab.projectId, created);
    return created.session;
  };

  const owner: WorkspaceOwner = {
    get lifetimeKey() {
      return lifetime;
    },
    get ready() {
      return slot.promise;
    },
    ensureReady() {
      // Only an explicit call while mounted replaces a failed slot; waiting/registering/bound slots are shared.
      if (mounted && slot.state === "failed") {
        slot = createReadinessSlot();
        register(slot);
      }
      return slot.promise;
    },
    lookup,
    admit,
    cleanupStatus: cleanup.status,
    isClosing: (projectId) => !entries.has(projectId) && closing.has(projectId),
    refusal(projectId) {
      if (retired) return "This tab is unavailable right now. Try again.";
      const pending = projectId ? drafts.refusal(projectId) : null;
      if (pending) return pending;
      if (projectId && entries.has(projectId) && closing.has(projectId)) return CLOSING_COPY;
      const entry = projectId ? entries.get(projectId) : undefined;
      if (entry?.state === "cleanup")
        return "This tab is still closing. Try again in a moment.";
      if (entry?.state === "closed")
        return "This tab was closed for a workspace change. Close it and open it again.";
      if (entry) return null;
      return entries.size >= MAX_RETAINED_CANVASES
        ? "Close a canvas or video before opening another."
        : null;
    },
    registerRetirement(listener) {
      retirement = listener;
      return () => {
        if (retirement === listener) retirement = null;
      };
    },
    titles,
    renameTab: titles.rename,
    closeTab,
    askDraftClose: (tabId) => {
      const tab = getTab(tabId);
      return tab?.draft && !retired
        ? prompt.ask({ tabId, title: tab.title, empty: isDraftEmpty(tabId), noun: projectNoun(tab) })
        : Promise.resolve('cancel');
    },
    answerDraftClose: prompt.answer,
    publishDraft: drafts.publish,
    publishNamed,
    nameRequests,
    keepDraft: drafts.keep,
    discardDraft: (tabId) => drafts.discard(tabId, prompt.consumeEmptyClose(tabId)),
    reopenCount: drafts.reopenCount,
    requestReopen(tabId) {
      const tab = getTab(tabId);
      if (retired || !mounted || !tab || entries.has(tab.projectId)) return;
      drafts.requestReopen(tab.projectId);
    },
    settleAll: cleanup.settleActive,
    settleForThreads: cleanup.settleThreads,
    retryRecovery: cleanup.retry,
    advance(next) {
      if (next === lifetime) return;
      lifetime = next;
      if (nativeRetired) {
        // A fresh lifetime after native retirement starts with an empty map.
        nativeRetired = false;
        retired = false;
        uninstallFonts ??= options.installFonts(active);
        notify();
        return;
      }
      if (retired) return;
      cleanup.pauseCurrent();
      titles.clear();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    mount() {
      if (nativeRetired) return () => {};
      retired = false;
      uninstallFonts ??= options.installFonts(active);
      mounted = true;
      generation++;
      // Fail closed: a failed registration rejects the slot (pane refusal + explicit Try again), never opens a replica.
      if (slot.state === "failed") slot = createReadinessSlot();
      register(slot);
      return () => {
        mounted = false;
        generation++;
        stop?.();
        stop = null;
        slot = createReadinessSlot(); // reset for a StrictMode replay
        retire();
      };
    },
  };
  return owner;
}
