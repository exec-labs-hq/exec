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
import { studioProjectList } from "../../../platform/tauri/studio/projects.js";
import { closeOwnedCanvasTab, createClosingMarks } from './workspace-tab-close.js';
import type { StudioWorkspaceOwner } from "./workspace-context.js";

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
  retryRecovery: (projectId: string) => Promise<void>;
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
  const cleanup = createEntryCleanup({
    entries,
    isRetired: () => retired,
    notify,
  });
  const closing = createClosingMarks(() => options.getTabs());
  // Account or window teardown: fence first, never settle old-account input.
  const retire = () => {
    if (retired) return;
    retired = true;
    uninstallFonts?.();
    uninstallFonts = null;
    retirement?.();
    const old = [...entries.values()];
    entries.clear();
    closing.clear();
    for (const entry of old) entry.session.retire();
    prompt.answer('cancel');
    notify();
  };
  const closeTab = (tabId: string, discard = false) => closeOwnedCanvasTab({
    tab: options.getTabs().find((tab) => tab.id === tabId), entries, closing,
    isRetired: () => retired, notify,
  }, discard);
  const drafts = createDraftLifecycle({
    getTab: (tabId) => options.getTabs().find((tab) => tab.id === tabId),
    closeTab,
    discardTab: (tabId) => closeTab(tabId, true),
    onTabChange: (change) => options.onTabChange(change),
    notify: () => notify(),
    isRetired: () => retired,
  });
  const nameRequests = createNameRequests();
  const publishNamed = createNamedSave({
    getTab: (tabId) => options.getTabs().find((tab) => tab.id === tabId),
    savedTitles: async (tab) => (await studioProjectList({ thread_id: tab.threadId })).projects.map((project) => project.title),
    publish: drafts.publish,
    requests: nameRequests,
  });
  /** Render-safe: only a live active entry bound to this exact thread. */
  const lookup = (tab: CanvasWorkspaceTab): StudioSession | null => {
    const entry = entries.get(tab.projectId);
    return !retired && entry?.state === "active" && entry.threadId === tab.threadId
      ? entry.session
      : null;
  };
  const isDraftEmpty = (tabId: string) => {
    const tab = options.getTabs().find((item) => item.id === tabId);
    return tab?.draft === true && lookup(tab)?.isEmpty() === true;
  };
  /** Effect-only: refusals are copy, never exceptions; an entry is never rebound to another thread. */
  const admit = (tab: CanvasWorkspaceTab): StudioSession | string => {
    if (retired) return "Canvas is unavailable right now. Try again.";
    const pending = drafts.refusal(tab.projectId);
    if (pending) return pending;
    const entry = entries.get(tab.projectId);
    if (entry) {
      if (entry.threadId !== tab.threadId)
        return "This canvas is open in another workspace. Close it there and try again.";
      if (entry.state === "cleanup")
        return "This canvas is still closing. Try again in a moment.";
      if (entry.state === "closed")
        return "This canvas was closed for a workspace change. Close its tab and open it again.";
      return entry.session;
    }
    if (entries.size >= MAX_RETAINED_CANVASES)
      return "Close a canvas before opening another.";
    // The constructor owns no listener, timer or native call before start(); a throw leaves only unreachable memory.
    let session: StudioSession;
    try {
      session = options.createSession(tab, (change) => options.onTabChange(change));
    } catch {
      return "Canvas is unavailable right now. Try again.";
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
    isClosing: (projectId) => !entries.has(projectId) && closing.has(projectId),
    refusal(projectId) {
      if (retired) return "Canvas is unavailable right now. Try again.";
      const pending = projectId ? drafts.refusal(projectId) : null;
      if (pending) return pending;
      if (projectId && entries.has(projectId) && closing.has(projectId)) return CLOSING_COPY;
      const entry = projectId ? entries.get(projectId) : undefined;
      if (entry?.state === "cleanup")
        return "This canvas is still closing. Try again in a moment.";
      if (entry?.state === "closed")
        return "This canvas was closed for a workspace change. Close its tab and open it again.";
      if (entry) return null;
      return entries.size >= MAX_RETAINED_CANVASES
        ? "Close a canvas before opening another."
        : null;
    },
    registerRetirement(listener) {
      retirement = listener;
      return () => {
        if (retirement === listener) retirement = null;
      };
    },
    async renameTab(tabId, title) {
      const tab = options.getTabs().find((item) => item.id === tabId);
      const entry = tab && entries.get(tab.projectId);
      if (!tab || !entry || entry.state !== "active") return;
      if (!(await entry.session.edit({ kind: "title", title }))) return;
      if (!retired && entries.get(tab.projectId) === entry)
        options.onTabChange({ tabId, title });
    },
    closeTab,
    askDraftClose: (tabId) => {
      const tab = options.getTabs().find((item) => item.id === tabId);
      return tab?.draft && !retired
        ? prompt.ask({ tabId, title: tab.title, empty: isDraftEmpty(tabId) })
        : Promise.resolve('cancel');
    },
    answerDraftClose: prompt.answer,
    publishDraft: drafts.publish,
    publishNamed,
    nameRequests,
    keepDraft: drafts.keep,
    discardDraft: (tabId) => drafts.discard(tabId),
    reopenCount: drafts.reopenCount,
    requestReopen(tabId) {
      const tab = options.getTabs().find((item) => item.id === tabId);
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
