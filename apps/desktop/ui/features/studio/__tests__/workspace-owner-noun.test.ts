import { expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { createWorkspaceOwner } from "../runtime/workspace-owner.js";

vi.mock("../../../platform/tauri/studio/projects.js", () => ({ studioProjectPublishDraft: vi.fn(), studioProjectDiscardDraft: vi.fn() }));
vi.mock("../../../platform/tauri/events.js", () => ({ on: async () => () => {} }));

const draft = (surface?: "editor"): CanvasWorkspaceTab => ({
  id: "tab-1", kind: "canvas", projectId: "cp_1", slug: "one", threadId: "thread", title: "One", pageId: null, draft: true, ...(surface && { surface }),
});

test.each([[undefined, "canvas"], ["editor", "video"]] as const)("closing an unsaved %s project asks about a %s", async (surface, noun) => {
  const tabs = [draft(surface)];
  const owner = createWorkspaceOwner({ lifetimeKey: "a", createSession: () => { throw new Error("no session"); }, getTabs: () => tabs, onTabChange: vi.fn(), installFonts: () => () => {} });
  void owner.askDraftClose("tab-1");
  expect(owner.getSnapshot().draftClose).toMatchObject({ tabId: "tab-1", noun });
  owner.answerDraftClose("cancel");
});
