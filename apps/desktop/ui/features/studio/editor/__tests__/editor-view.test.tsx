// Seam: the REAL EditorView mounts the timeline as a fixed, full-pane editor, hands it the owner's optional prompt port,
// and says "video" where the canvas says "canvas". Session, import, drop, shortcuts and the dock itself are replaced.
import { act, type PropsWithChildren } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { tab } from "../../__tests__/support/chrome-fixture.js";

const h = vi.hoisted(() => ({
  dock: null as null | Record<string, unknown>,
  status: null as null | Record<string, unknown>,
  view: { state: "ready", editor: null, project: {}, clientId: "c", canEdit: true, history: { canUndo: false, canRedo: false } } as Record<string, unknown>,
  exportActivity: vi.fn(),
}));
vi.mock("../../runtime/useStudioSession.js", () => ({
  useStudioSession: () => ({ view: h.view, refusal: null, session: null }),
}));
vi.mock("../../timeline/video-dock-public.js", () => ({
  LazyTimelineDock: (props: Record<string, unknown>) => { h.dock = props; return <div data-testid="mock-dock" />; },
  flushPendingInspectorEdits: vi.fn(),
  cancelPendingInspectorEdits: vi.fn(),
}));
vi.mock("../../components/CanvasViewStatus.js", () => ({
  CanvasViewStatus: (props: Record<string, unknown>) => { h.status = props; return null; },
}));
vi.mock("../../runtime/useCanvasImport.js", () => ({ useCanvasImport: () => ({ importMedia: async () => {}, importToast: null, dismissImportToast: () => {} }) }));
vi.mock("../../runtime/useExportActivity.js", () => ({ useExportActivity: (projectId: string) => { h.exportActivity(projectId); return {}; } }));
vi.mock("../runtime/useEditorFileDrop.js", () => ({ useEditorFileDrop: () => {} }));
vi.mock("../runtime/useEditorShortcuts.js", () => ({ useEditorShortcuts: () => {} }));
vi.mock("../runtime/useEditorTimelineBridge.js", () => ({
  useEditorTimelineBridge: () => ({
    externalHover: null, popoutContext: undefined, importCallbacks: {}, onTimelineFileDrag: () => {}, onTimelineFileDrop: () => {}, importForTimeline: () => {},
  }),
}));
vi.mock("../components/EditorTitleBar.js", () => ({ EditorTitleBar: ({ children }: PropsWithChildren) => <header data-testid="title-bar">{children}</header> }));
import { EditorView } from "../components/EditorView.js";

let root: Root; let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.dock = null; h.status = null;
  h.view = { state: "ready", editor: null, project: {}, clientId: "c", canEdit: true, history: { canUndo: false, canRedo: false } };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const base = { tab, bottomInset: 0, onActivate: () => {}, onClose: () => {}, isFocused: () => true };

test("the timeline fills the pane as a locked, expanded editor", async () => {
  await act(async () => root.render(<EditorView {...base} />));
  expect(h.dock).toMatchObject({ projectId: tab.projectId, clientId: "c", mode: "expanded", modeLocked: true, surfaceVisible: true });
  expect(host.querySelector('[data-testid="title-bar"]')).not.toBeNull();
});

test("a connected owner's prompt port reaches the timeline as the audio target request", async () => {
  const onFocusPrompt = vi.fn();
  await act(async () => root.render(<EditorView {...base} onFocusPrompt={onFocusPrompt} />));
  (h.dock!.onFocusPrompt as () => void)();
  expect(onFocusPrompt).toHaveBeenCalledExactlyOnceWith({ kind: "timeline_audio" });
});

test("without an owner the timeline receives no prompt port, so the control stays hidden", async () => {
  await act(async () => root.render(<EditorView {...base} />));
  expect(h.dock!.onFocusPrompt).toBeUndefined();
});

test("a project that has not loaded draws no timeline and no title row, and the status speaks of the video", async () => {
  h.view = { state: "loading", editor: null, project: null, clientId: "c" };
  await act(async () => root.render(<EditorView {...base} />));
  expect(h.dock).toBeNull();
  expect(host.querySelector('[data-testid="title-bar"]')).toBeNull();
  expect(h.status).toMatchObject({ noun: "video" });
});

test("the pane stays clear of the floating prompt by the owner's inset", async () => {
  await act(async () => root.render(<EditorView {...base} bottomInset={96} />));
  expect(host.querySelector<HTMLElement>('[data-testid="editor-view"]')!.style.paddingBottom).toBe("96px");
});

test("the export status of the video is kept current while the editor is open", async () => {
  await act(async () => root.render(<EditorView {...base} />));
  expect(h.exportActivity).toHaveBeenCalledWith(tab.projectId);
});

test("the Editor opens directly to the timeline with history controls in the title bar", async () => {
  await act(async () => root.render(<EditorView {...base} />));

  const buttons = host.querySelectorAll('[data-testid="title-bar"] button');
  expect(Array.from(buttons, (button) => button.getAttribute("aria-label"))).toEqual(["Undo", "Redo"]);
  expect(h.dock).not.toHaveProperty("templatePage");
});

test("keeps LazyTimelineDock mounted across transient Cmd+S save re-admission for the same projectId", async () => {
  await act(async () => root.render(<EditorView {...base} />));
  const firstDockEl = host.querySelector('[data-testid="mock-dock"]');
  expect(firstDockEl).not.toBeNull();
  expect(h.dock).toMatchObject({ editorMediaAccess: "write" });

  h.view = { state: "loading", editor: null, project: null, clientId: "c", canEdit: false, history: { canUndo: false, canRedo: false } };
  await act(async () => root.render(<EditorView {...base} />));
  expect(host.querySelector('[data-testid="mock-dock"]')).toBe(firstDockEl);
  expect(h.dock).toMatchObject({ projectId: tab.projectId, editorMediaAccess: "read" });

  h.view = { state: "ready", editor: null, project: {}, clientId: "c2", canEdit: true, history: { canUndo: true, canRedo: false } };
  await act(async () => root.render(<EditorView {...base} />));
  expect(host.querySelector('[data-testid="mock-dock"]')).toBe(firstDockEl);
  expect(h.dock).toMatchObject({ clientId: "c2", editorMediaAccess: "write" });
});
