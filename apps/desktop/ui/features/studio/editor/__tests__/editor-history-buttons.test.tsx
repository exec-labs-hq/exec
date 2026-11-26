import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EditorHistoryButtons } from "../components/EditorHistoryButtons.js";

const history = { revision: 3, canUndo: true, canRedo: false, undoLabel: "Trim clip", redoLabel: null };
let root: Root; let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const mount = async (props: Partial<Parameters<typeof EditorHistoryButtons>[0]> = {}) => {
  const onUndo = vi.fn(); const onRedo = vi.fn();
  await act(async () => root.render(<EditorHistoryButtons history={history} canEdit onUndo={onUndo} onRedo={onRedo} {...props} />));
  return { onUndo, onRedo };
};
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

test("Undo names the step it would take and steps back once; Redo is disabled with nothing to redo", async () => {
  const { onUndo, onRedo } = await mount();
  expect(button("Undo").title).toBe("Undo Trim clip");
  expect(button("Redo").disabled).toBe(true);
  await act(async () => button("Undo").click());
  await act(async () => button("Redo").click());
  expect(onUndo).toHaveBeenCalledOnce();
  expect(onRedo).not.toHaveBeenCalled();
});

test("a view-only video can step neither way", async () => {
  await mount({ canEdit: false, history: { ...history, canRedo: true, redoLabel: "Split" } });
  expect(button("Undo").disabled).toBe(true);
  expect(button("Redo").disabled).toBe(true);
});
