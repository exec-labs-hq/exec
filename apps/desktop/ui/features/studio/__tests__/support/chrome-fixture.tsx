import { createNameRequests } from "../../runtime/name-requests.js";
import { StudioWorkspaceContext, type StudioWorkspaceOwner } from "../../runtime/workspace-context.js";
import type { StudioSession } from "../../runtime/project-session.js";
import type { CanvasWorkspaceTab } from "../../../../entities/workspace-tab/model/types.js";
import { vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createEditor, type Editor } from "@exec-studio/core/editor";
import type { StudioProjectView } from "../../model/project-view.js";
import { Live } from "./inspector-fixture.js";
export { byLabel, click, find, press, setValue } from "./inspector-fixture.js";

/**
 * A real Editor and a mounted React root, WITHOUT a ProjectDoc: binding a ProjectDoc currently throws
 * "Unexpected content type" in this checkout (two yjs copies), which breaks every createFixture test.
 * The panels under test only edit through the (faked) session, so the Editor alone is the honest seam.
 */
export interface ChromeFixture {
  editor: Editor; container: HTMLDivElement; root: Root; view: StudioProjectView; dispose: () => Promise<void>;
}
export function createChromeFixture(): ChromeFixture {
  const editor = createEditor({ getViewportSize: () => ({ width: 960, height: 640 }) });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const view = {
    state: "ready", editor, project: null, clientId: "c", canEdit: true, saveError: null, diskConflict: null,
    history: { revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
    retry: async () => {}, resolveConflict: async () => {},
  } as unknown as StudioProjectView;
  return { editor, container, root, view, dispose: async () => {
    await act(async () => root.unmount()); editor.dispose(); container.remove();
  } };
}
export const renderLive = (f: ChromeFixture, node: ReactNode) =>
  act(async () => f.root.render(<Live editor={f.editor}>{node}</Live>));

export const tab = {
  id: "tab-1", kind: "canvas", title: "Canvas", projectId: "cp_1", slug: "c", threadId: "t1", pageId: null,
} as unknown as CanvasWorkspaceTab;

/** A narrow session double: only the authority and the call order the chrome reads. The editor stays real. */
export function fakeSession(log: string[] = [], options: { canEdit?: boolean; result?: boolean } = {}) {
  const state = { canEdit: options.canEdit ?? true, result: options.result ?? true };
  const edit = vi.fn(async (change: unknown) => { log.push(`edit:${(change as { kind: string }).kind}`); return state.result; });
  const session = { getCanEdit: () => state.canEdit, edit, settle: vi.fn(async () => {}) } as unknown as StudioSession;
  return { session, edit, state };
}

/** Owner whose `lookup` returns whatever `current.session` is at call time. */
export function workspace(current: { session: StudioSession | null }, extra: Partial<StudioWorkspaceOwner> = {}) {
  const owner = { lookup: () => current.session, nameRequests: createNameRequests(), ...extra } as unknown as StudioWorkspaceOwner;
  return ({ children }: { children: ReactNode }) => (
    <StudioWorkspaceContext.Provider value={owner}>{children}</StudioWorkspaceContext.Provider>
  );
}
