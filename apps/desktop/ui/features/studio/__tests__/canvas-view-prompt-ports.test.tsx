// Seam: the REAL CanvasView hands the owner's optional prompt/code ports to CanvasChrome unchanged, and omits them
// when the owner has not connected them, so no dead control ships. Chrome, surface and session hooks are replaced.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { tab } from "./support/chrome-fixture.js";

const h = vi.hoisted(() => ({
  chrome: null as null | Record<string, unknown>,
  dock: null as null | Record<string, unknown>,
  project: { meta: new Map() } as null | Record<string, unknown>,
}));
vi.mock("../runtime/useStudioSession.js", () => ({
  useStudioSession: () => ({ view: { state: "ready", editor: null, project: h.project, clientId: "c" }, refusal: null, session: null }),
}));
vi.mock("../timeline/public.js", () => ({
  useTimelineDockState: () => ({ open: true, mode: "dock", dockHeight: 240, setMode: vi.fn(), setDockHeight: vi.fn(), setOpen: vi.fn(), toggleOpen: vi.fn(), toggleExpanded: vi.fn() }),
}));
vi.mock("../timeline/video-dock-public.js", () => ({
  LazyTimelineDock: (props: Record<string, unknown>) => { h.dock = props; return null; },
}));
vi.mock("../runtime/useCanvasViewport.js", () => ({ useCanvasViewport: () => () => {} }));
vi.mock("../runtime/usePresentationThemeOwner.js", () => ({ usePresentationThemeOwner: () => ({}) }));
vi.mock("../runtime/useCanvasImport.js", () => ({ useCanvasImport: () => ({ importMedia: async () => {}, importError: null }) }));
vi.mock("../runtime/useGenerationOverlay.js", () => ({ useGenerationOverlay: () => ({}) }));
vi.mock("../runtime/useCanvasClipboard.js", () => ({ useCanvasClipboard: () => ({ copySelection: vi.fn(), pasteAt: vi.fn(), clipboardNotice: null }) }));
vi.mock("../runtime/useCanvasDrop.js", () => ({ useCanvasDrop: () => {} }));
vi.mock("../components/CanvasSurfacePane.js", () => ({ CanvasSurfacePane: () => null }));
vi.mock("../components/CanvasViewStatus.js", () => ({ CanvasViewStatus: () => null }));
vi.mock("../runtime/useCanvasKitPreparation.js", () => ({ useCanvasKitPreparation: () => ({ status: "ready", canvasKit: {} }) }));
vi.mock("../components/chrome/CanvasChrome.js", () => ({
  CanvasChrome: (props: Record<string, unknown>) => { h.chrome = props; return null; },
}));
import { CanvasView } from "../components/CanvasView.js";

let root: Root; let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.chrome = null;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const base = { tab, bottomInset: 0, onActivate: () => {}, onClose: () => {}, isFocused: () => true };

test("a connected owner's prompt port reaches the chrome and timeline dock", async () => {
  const onFocusPrompt = vi.fn();
  await act(async () => root.render(<CanvasView {...base} onFocusPrompt={onFocusPrompt} />));
  (h.chrome!.onFocusPrompt as (intent: unknown) => void)({ kind: "selection" });
  expect(onFocusPrompt).toHaveBeenCalledExactlyOnceWith({ kind: "selection" });
  expect(typeof h.dock?.onFocusPrompt).toBe("function");
  (h.dock!.onFocusPrompt as () => void)();
  expect(onFocusPrompt).toHaveBeenLastCalledWith({ kind: "timeline_audio" });
});

test("without an owner the chrome and timeline dock receive no prompt port, so the control stays hidden", async () => {
  await act(async () => root.render(<CanvasView {...base} />));
  expect(h.chrome).not.toBeNull();
  expect(h.chrome!.onFocusPrompt).toBeUndefined();
  expect(h.dock?.onFocusPrompt).toBeUndefined();
});
