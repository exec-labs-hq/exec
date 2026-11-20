import { expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import type { StudioSession } from "../runtime/project-session.js";
import { createWorkspaceOwner } from "../runtime/workspace-owner.js";

const native = vi.hoisted(() => ({ discard: vi.fn() }));
vi.mock("../../../platform/tauri/studio/projects.js", () => ({
  studioProjectPublishDraft: vi.fn(),
  studioProjectDiscardDraft: native.discard,
}));
vi.mock("../../../platform/tauri/events.js", () => ({ on: async () => () => {} }));

const draft: CanvasWorkspaceTab = {
  id: "tab-1", kind: "canvas", projectId: "cp_1", slug: "canvas-1", threadId: "thread", title: "Canvas 1", pageId: null, draft: true,
};

test.each([
  ["Close on an empty canvas discards only while it is still empty", true, { only_if_empty: true }],
  ["Discard of a canvas with content always discards it", false, {}],
])("%s", async (_name, empty, condition) => {
  native.discard.mockReset().mockResolvedValue({});
  const owner = createWorkspaceOwner({
    lifetimeKey: "account/one",
    createSession: () => ({
      settle: async () => {}, close: async () => {}, discard: async () => {}, retire: vi.fn(), isEmpty: () => empty,
    }) as unknown as StudioSession,
    getTabs: () => [draft],
    onTabChange: vi.fn(),
    installFonts: () => () => {},
  });
  owner.mount();
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (typeof owner.admit(draft) === "string") throw new Error("setup admission refused");
  const asked = owner.askDraftClose(draft.id);
  owner.answerDraftClose("discard");
  expect(await asked).toBe("discard");
  expect(await owner.discardDraft(draft.id)).toBe(true);
  expect(native.discard).toHaveBeenCalledExactlyOnceWith({ thread_id: "thread", project_id: "cp_1", slug: "canvas-1", ...condition });
});
