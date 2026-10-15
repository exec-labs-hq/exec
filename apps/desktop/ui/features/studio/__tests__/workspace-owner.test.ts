import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import type { StudioSession } from "../runtime/project-session.js";
import { at } from "./support/at.js";
import {
  createWorkspaceOwner,
  MAX_RETAINED_CANVASES,
  type WorkspaceOwner,
} from "../runtime/workspace-owner.js";

const events = vi.hoisted(() => ({
  retired: null as null | ((payload: unknown) => void),
}));
const native = vi.hoisted(() => ({ publish: vi.fn(), discard: vi.fn() }));
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectPublishDraft: native.publish,
  studioProjectDiscardDraft: native.discard,
}));
vi.mock("../../../platform/tauri/events.js", () => ({
  on: async (_name: string, callback: (payload: unknown) => void) => {
    events.retired = callback;
    return () => {
      events.retired = null;
    };
  },
}));

type Fake = StudioSession & {
  settle: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  pauseForCleanup: ReturnType<typeof vi.fn>;
  retire: ReturnType<typeof vi.fn>;
  edit: ReturnType<typeof vi.fn>;
};
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tab = (n: number): CanvasWorkspaceTab => ({
  id: `tab-${n}`,
  kind: "canvas",
  projectId: `cp_${n}`,
  slug: `canvas-${n}`,
  threadId: "thread",
  title: `Canvas ${n}`,
  pageId: null,
});

let tabs: CanvasWorkspaceTab[];
let created: Fake[];
const changed = vi.fn();
const uninstall = vi.fn();
const installFonts = vi.fn((_isCurrent: () => boolean) => uninstall);
function makeOwner(lifetimeKey = "account/one") {
  return createWorkspaceOwner({
    lifetimeKey,
    createSession: () => {
      const session = {
        settle: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
        pauseForCleanup: vi.fn(),
        retire: vi.fn(),
        edit: vi.fn(async () => true),
      } as unknown as Fake;
      created.push(session);
      return session;
    },
    getTabs: () => tabs,
    onTabChange: changed,
    installFonts,
  });
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
async function mounted(lifetimeKey?: string) {
  const owner = makeOwner(lifetimeKey);
  const stop = owner.mount();
  await flush();
  return { owner, stop };
}
/**
 * Explicit unit setup through the effect-only admission port. Setup must succeed, so a refusal here is a
 * test error; refusal COPY is asserted directly on `owner.admit` where a case exercises it.
 */
function admitted(owner: WorkspaceOwner, item: CanvasWorkspaceTab): Fake {
  const result = owner.admit(item);
  if (typeof result === "string") throw new Error(`setup admission refused: ${result}`);
  return result as Fake;
}
const UNAVAILABLE = "Canvas is unavailable right now. Try again.";
beforeEach(() => {
  tabs = [];
  created = [];
  vi.clearAllMocks();
  events.retired = null;
});
afterEach(() => vi.useRealTimers());

test("a same-account lifetime change pauses each active entry and closes it once, holding capacity until then", async () => {
  const { owner } = await mounted();
  const closes = Array.from({ length: MAX_RETAINED_CANVASES }, () => deferred());
  tabs = closes.map((_, i) => tab(i));
  tabs.forEach((item) => admitted(owner, item));
  created.forEach((session, i) => session.close.mockReturnValue(at(closes, i).promise));
  // Admission at the cap returns refusal copy (it never throws) and allocates nothing.
  expect(owner.admit(tab(99))).toBe("Close a canvas before opening another.");
  expect(created).toHaveLength(MAX_RETAINED_CANVASES);
  owner.advance("account/two");
  created.forEach((session) => {
    expect(session.pauseForCleanup).toHaveBeenCalledOnce();
    expect(session.close).toHaveBeenCalledOnce();
    expect(session.retire).not.toHaveBeenCalled();
  });
  expect(owner.refusal(null)).toBe("Close a canvas before opening another.");
  expect(owner.refusal("cp_0")).toBe("This canvas is still closing. Try again in a moment.");
  at(closes, 0).resolve();
  await flush();
  expect(at(created, 0).retire).toHaveBeenCalledOnce();
  expect(owner.refusal(null)).toBeNull();
  owner.advance("account/three");
  expect(at(created, 1).pauseForCleanup).toHaveBeenCalledOnce();
  expect(at(created, 1).close).toHaveBeenCalledOnce();
});

test("a failed cleanup close retains its entry with manual Try again and never retries by itself", async () => {
  const { owner } = await mounted();
  vi.useFakeTimers();
  const item = tab(1);
  tabs = [item];
  const session = admitted(owner, item);
  session.close.mockRejectedValueOnce(new Error("offline"));
  owner.advance("account/two");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(session.close).toHaveBeenCalledOnce();
  expect(session.retire).not.toHaveBeenCalled();
  expect(owner.getSnapshot().recovery).toEqual([
    { projectId: "cp_1", title: "Canvas 1", state: "cleanup" },
  ]);
  await owner.retryRecovery("cp_1");
  expect(session.close).toHaveBeenCalledTimes(2);
  expect(session.retire).toHaveBeenCalledOnce();
  expect(owner.getSnapshot().recovery).toEqual([]);
  expect(owner.refusal("cp_1")).toBeNull();
});

test("a late old close cannot remove or retire a replacement owner", async () => {
  const { owner, stop } = await mounted();
  const item = tab(1);
  tabs = [item];
  const old = admitted(owner, item);
  const close = deferred();
  old.close.mockReturnValue(close.promise);
  owner.advance("account/two");
  stop();
  const revived = owner.mount();
  await flush();
  const replacement = admitted(owner, item);
  expect(replacement).not.toBe(old);
  close.resolve();
  await flush();
  expect(old.retire).toHaveBeenCalled();
  expect(replacement.retire).not.toHaveBeenCalled();
  expect(owner.lookup(item)).toBe(replacement); // render-only read of the live entry; nothing is created
  expect(owner.admit(item)).toBe(replacement);
  revived();
});

test("account teardown retires active and cleanup entries without settling old input", async () => {
  const { owner, stop } = await mounted();
  tabs = [tab(1)];
  const paused = admitted(owner, at(tabs, 0));
  paused.close.mockReturnValue(deferred().promise);
  owner.advance("account/two");
  tabs = [tab(2)];
  const active = admitted(owner, at(tabs, 0));
  stop();
  for (const session of [active, paused]) {
    expect(session.retire).toHaveBeenCalledOnce();
    expect(session.settle).not.toHaveBeenCalled();
  }
  expect(owner.admit(tab(1))).toBe(UNAVAILABLE); // a retired owner refuses with copy and allocates nothing
  expect(owner.lookup(tab(2))).toBeNull();
  expect(created).toHaveLength(2);
  expect(uninstall).toHaveBeenCalledOnce();
});

test("composed leave settles only active canvases and denies on a failed settlement", async () => {
  const { owner } = await mounted();
  tabs = [tab(1), tab(2)];
  const sessions = tabs.map((item) => admitted(owner, item));
  const one = at(sessions, 0);
  const two = at(sessions, 1);
  expect(await owner.settleAll()).toBe(true);
  two.settle.mockRejectedValueOnce(new Error("drain failed"));
  expect(await owner.settleAll()).toBe(false);
  expect(owner.getSnapshot().recovery).toEqual([
    { projectId: "cp_2", title: "Canvas 2", state: "active" },
  ]);
  await owner.retryRecovery("cp_2");
  expect(owner.getSnapshot().recovery).toEqual([]);
  expect(one.close).not.toHaveBeenCalled();
});

test("explicit close removes only its exact entry and failure retains the owner", async () => {
  const { owner } = await mounted();
  tabs = [tab(1)];
  expect(await owner.closeTab("tab-9")).toBe(false);
  expect(await owner.closeTab("tab-1")).toBe(true);
  const session = admitted(owner, at(tabs, 0));
  session.close.mockRejectedValueOnce(new Error("offline"));
  expect(await owner.closeTab("tab-1")).toBe(false);
  expect(owner.lookup(at(tabs, 0))).toBe(session);
  expect(session.retire).not.toHaveBeenCalled();
  expect(await owner.closeTab("tab-1")).toBe(true);
  expect(session.retire).toHaveBeenCalledOnce();
});

test("a rename completing after retirement cannot rename the durable tab", async () => {
  const { owner, stop } = await mounted();
  tabs = [tab(1)];
  const session = admitted(owner, at(tabs, 0));
  const edit = deferred<boolean>();
  session.edit.mockReturnValue(edit.promise);
  const rename = owner.renameTab("tab-1", "Late");
  stop();
  edit.resolve(true);
  await rename;
  expect(changed).not.toHaveBeenCalled();
});

test("native retirement fences every owner; only a new lifetime revives with an empty map and fonts", async () => {
  const { owner } = await mounted();
  tabs = [tab(1)];
  const old = admitted(owner, at(tabs, 0));
  events.retired?.({});
  expect(old.retire).toHaveBeenCalledOnce();
  expect(uninstall).toHaveBeenCalledOnce();
  expect(owner.admit(at(tabs, 0))).toBe(UNAVAILABLE);
  expect(owner.lookup(at(tabs, 0))).toBeNull();
  owner.advance("account/one");
  expect(owner.admit(at(tabs, 0))).toBe(UNAVAILABLE);
  owner.advance("account/two");
  const fresh = admitted(owner, at(tabs, 0));
  expect(fresh).not.toBe(old);
  expect(installFonts).toHaveBeenCalledTimes(2);
  expect(old.pauseForCleanup).not.toHaveBeenCalled();
});

test("saving a draft closes its canvas, refuses to reopen it meanwhile, retargets the tab and then lets it reopen", async () => {
  const { owner } = await mounted();
  tabs = [{ ...tab(1), draft: true }];
  const session = admitted(owner, at(tabs, 0));
  let release!: (value: { slug: string; dirLabel: string }) => void;
  native.publish.mockReturnValue(new Promise((done) => { release = done; }));
  const saving = owner.publishDraft("tab-1");
  await flush();
  expect(session.close).toHaveBeenCalledOnce();
  expect(native.publish).toHaveBeenCalledWith({ thread_id: "thread", project_id: "cp_1", slug: "canvas-1" });
  expect(owner.admit(at(tabs, 0))).toBe("Saving this canvas. One moment.");
  expect(owner.refusal("cp_1")).toBe("Saving this canvas. One moment.");
  release({ slug: "landing", dirLabel: "canvases/landing" });
  expect(await saving).toBe(true);
  expect(changed).toHaveBeenCalledWith({ tabId: "tab-1", slug: "landing", draft: false });
  expect(owner.reopenCount("cp_1")).toBe(1);
  expect(typeof owner.admit(at(tabs, 0))).toBe("object");
});

test("a canvas that is not a draft is never saved or discarded, so its folder is never touched", async () => {
  const { owner } = await mounted();
  tabs = [tab(1)];
  admitted(owner, at(tabs, 0));
  expect(await owner.publishDraft("tab-1")).toBe(false);
  expect(await owner.discardDraft("tab-1")).toBe(false);
  expect(native.publish).not.toHaveBeenCalled();
  expect(native.discard).not.toHaveBeenCalled();
});

test("closing an unsaved canvas asks first, publishes the question in the snapshot, and carries the answer back", async () => {
  const { owner } = await mounted();
  tabs = [{ ...tab(1), draft: true }, tab(2)];
  const asked = owner.askDraftClose("tab-1");
  expect(owner.getSnapshot().draftClose).toEqual({ tabId: "tab-1", title: "Canvas 1", empty: false });
  owner.answerDraftClose('keep');
  expect(await asked).toBe('keep');
  expect(owner.getSnapshot().draftClose).toBeNull();
  expect(await owner.askDraftClose("tab-2")).toBe('cancel'); // a saved canvas is never asked about
});

test("a question still open when the owner retires is answered no, so nothing waits forever", async () => {
  const { owner } = await mounted();
  tabs = [{ ...tab(1), draft: true }];
  const asked = owner.askDraftClose("tab-1");
  events.retired?.({});
  expect(await asked).toBe('cancel');
});
