import { act, cloneElement, isValidElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createEditor, type Editor } from "@exec-studio/core/editor";
import { createProjectDoc, type ProjectDoc } from "@exec-studio/sync";
import { useEditorRevision } from "../../runtime/useEditorRevision.js";
import type { StudioProjectView } from "../../model/project-view.js";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/**
 * A real Editor, a real (unbound) ProjectDoc and a mounted React root. The Editor is deliberately NOT
 * bound to the ProjectDoc: under the Desktop vmThreads pool, Yjs rejects objects created by the engine
 * (cross-realm prototypes, "Unexpected content type"), and the panels edit only through the Editor.
 * Host synchronization has its own owning tests through the real native JSON boundary.
 */
export interface Fixture {
  editor: Editor;
  project: ProjectDoc;
  container: HTMLDivElement;
  root: Root;
  view: StudioProjectView;
  dispose: () => Promise<void>;
}
export function createFixture(id = "inspector-project"): Fixture {
  const editor = createEditor({ getViewportSize: () => ({ width: 960, height: 640 }) });
  const project = createProjectDoc({ id, title: "Inspector" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const view: StudioProjectView = {
    state: "ready",
    editor,
    project,
    clientId: "inspector-client",
    canEdit: true,
    saveError: null,
    diskConflict: null,
    history: { revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
    retry: async () => {},
    resolveConflict: async () => {},
  };
  return {
    editor, project, container, root, view,
    dispose: async () => {
      await act(async () => root.unmount());
      editor.dispose();
      project.doc.destroy();
      container.remove();
    },
  };
}
/** Re-renders on every engine change, as the panels' parent does. */
export function Live({ editor, children }: { editor: Editor; children: ReactNode }) {
  useEditorRevision(editor);
  // A fresh element each render, as the panels' parent produces: an identical element would bail out of re-rendering.
  return <>{isValidElement(children) ? cloneElement(children) : children}</>;
}
export const render = (fixture: Pick<Fixture, "root" | "editor">, node: ReactNode) =>
  act(async () => fixture.root.render(<Live editor={fixture.editor}>{node}</Live>));
export function find<T extends Element = HTMLElement>(fixture: Pick<Fixture, "container">, selector: string): T {
  const node = fixture.container.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}
export const byLabel = <T extends Element = HTMLElement>(fixture: Pick<Fixture, "container">, label: string) =>
  find<T>(fixture, `[aria-label="${label}"]`);
export const click = (element: HTMLElement) => act(async () => element.click());
export function setValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  return act(async () => {
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
export const press = (element: HTMLElement, key: string) =>
  act(async () => element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
export const fill = (r: number, g: number, b: number, a = 1) => ({
  type: "SOLID" as const,
  color: { r, g, b, a },
  opacity: 1,
  visible: true,
});
