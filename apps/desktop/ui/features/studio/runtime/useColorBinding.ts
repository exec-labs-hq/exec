import type { Editor } from "@exec-studio/core/editor";
import type { Color, SceneNode, Variable } from "@exec-studio/scene-graph";
import { randomHex } from "@exec-studio/scene-graph/random";
export type PaintField = "fills" | "strokes";
const bindingPath = (field: PaintField, index: number) =>
  `${field}/${index}/color`;
/** Binding glue over the recorded editor actions: bind, detach, create-and-bind, remove-with-shift. */
export function useColorBinding(
  editor: Editor,
  field: PaintField,
  getCanEdit: () => boolean,
) {
  const path = (index: number) => bindingPath(field, index);
  const variables = (): Variable[] => editor.getVariablesByType("COLOR");
  const collectionName = (variable: Variable) =>
    editor.getCollection(variable.collectionId)?.name ?? "";
  /** The engine refuses an index a selected node lacks, so binding needs it on all of them. */
  const bindable = (nodes: readonly SceneNode[], index: number) =>
    nodes.length > 0 && nodes.every((node) => node[field].length > index);
  const boundId = (node: SceneNode, index: number): string | undefined =>
    node.boundVariables[path(index)];
  const attempt = (label: string, run: () => void): boolean => {
    if (!getCanEdit()) return false;
    try {
      editor.undo.runBatch(label, run);
      return true;
    } catch {
      return false;
    }
  };
  const bind = (nodes: readonly SceneNode[], index: number, id: string) =>
    bindable(nodes, index) &&
    attempt("Bind variable", () =>
      nodes.forEach((node) => editor.bindVariable(node.id, path(index), id)),
    );
  const detach = (nodes: readonly SceneNode[], index: number) =>
    attempt("Unbind variable", () =>
      nodes.forEach((node) => editor.unbindVariable(node.id, path(index))),
    );
  /** One undo step: reuse or add the document's color collection, add the variable, bind it. */
  const create = (
    nodes: readonly SceneNode[],
    index: number,
    name: string,
    color: Color,
  ) =>
    bindable(nodes, index) &&
    attempt("Create color variable", () => {
      const existing = editor
        .getCollections()
        .find((collection) =>
          collection.variableIds.some(
            (id) => editor.getVariable(id)?.type === "COLOR",
          ),
        );
      const collection = existing ?? {
        id: `col:${randomHex(8)}`,
        name: "Colors",
        modes: [{ modeId: "default", name: "Mode 1" }],
        defaultModeId: "default",
        variableIds: [] as string[],
      };
      if (!existing) editor.addCollection(collection);
      const id = `var:${randomHex(8)}`;
      editor.addVariable({
        id,
        name: name.trim() || "New color",
        type: "COLOR",
        collectionId: collection.id,
        valuesByMode: Object.fromEntries(
          collection.modes.map((mode) => [mode.modeId, color]),
        ),
        description: "",
        hiddenFromPublishing: false,
      });
      nodes.forEach((node) => editor.bindVariable(node.id, path(index), id));
    });
  /**
   * Bindings are by array index, so removing entry `index` would silently re-point the
   * later ones. Capture the bindings, unbind the affected indices, let the caller remove
   * the entry, then re-bind the survivors one index lower. Runs inside the caller's batch.
   */
  const beforeRemove = (nodes: readonly SceneNode[], index: number) => {
    const moved: { id: string; from: number; variable: string }[] = [];
    for (const node of nodes)
      node[field].forEach((_, at) => {
        const variable = boundId(node, at);
        if (at >= index && variable) {
          moved.push({ id: node.id, from: at, variable });
          editor.unbindVariable(node.id, path(at));
        }
      });
    return () =>
      moved.forEach(({ id, from, variable }) => {
        if (from > index) editor.bindVariable(id, path(from - 1), variable);
      });
  };
  return {
    path,
    variables,
    collectionName,
    bindable,
    boundId,
    bind,
    detach,
    create,
    beforeRemove,
    resolve: (id: string) => editor.resolveColorVariable(id),
    name: (id: string) => editor.getVariable(id)?.name ?? "Variable",
  };
}
