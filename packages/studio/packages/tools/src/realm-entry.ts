import { SceneGraph } from "@exec-studio/scene-graph";
import { designJSXRenderer } from "./realm-services";
import { localIcons } from "./icons";
import { encodeNode, decodeNode } from "./realm-codec";
import { cloneDeep } from "es-toolkit/object";
import { classifyRenderError } from "./render-failure";
function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length === 1 && Array.isArray(record.$studioBinary))
      return new Uint8Array(record.$studioBinary as number[]);
    return Object.fromEntries(
      Object.entries(record).map(([key, child]) => [key, decode(child)]),
    );
  }
  return value;
}
function encode(_key: string, value: unknown) {
  return value instanceof Uint8Array ? { $studioBinary: [...value] } : value;
}
export async function run(inputJSON: string) {
  try {
    globalThis.structuredClone = cloneDeep;
    const input = JSON.parse(inputJSON);
    let local = 0;
    let graph: SceneGraph;
    graph = new SceneGraph(() => {
      let id: string;
      do {
        id = `${input.session}:${++local}`;
      } while (graph?.nodes.has(id));
      return id;
    });
    graph.nodes.clear();
    graph.rootId = input.root;
    for (const node of input.nodes)
      graph.nodes.set(
        node.id,
        decodeNode(decode(node) as Record<string, unknown>),
      );
    for (const variable of input.variables)
      graph.variables.set(variable.id, decode(variable) as never);
    for (const collection of input.collections)
      graph.variableCollections.set(collection.id, decode(collection) as never);
    const placement = input.placement;
    const results = await designJSXRenderer(localIcons).renderJSX(
      graph,
      input.args.jsx,
      placement,
    );
    const first = results[0];
    const result = {
      id: first.id,
      name: first.name,
      type: first.type,
      children: first.childIds,
      ...(first.warnings ? { warnings: first.warnings } : {}),
      ...(results.length > 1
        ? {
            siblings: results
              .slice(1)
              .map(({ id, name, type }) => ({ id, name, type })),
          }
        : {}),
    };
    const output = JSON.stringify(
      {
        ok: true,
        nodes: [...graph.nodes.values()].map(encodeNode),
        roots: results,
        result,
      },
      encode,
    );
    if (output.length > 64 * 1024 * 1024)
      throw new Error("Canvas render output is too large");
    (globalThis as unknown as { __result: string }).__result = output;
  } catch (error) {
    (globalThis as unknown as { __result: string }).__result = JSON.stringify({
      ok: false,
      ...classifyRenderError(error),
    });
  }
}
