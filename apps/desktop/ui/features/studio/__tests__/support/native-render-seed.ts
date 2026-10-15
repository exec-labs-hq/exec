// Agent fixture seed through the REAL Host render tool. The result shape is the COPIED adapter's
// (core/tools/create/render.ts == tools/realm-entry.ts): {id,name,type,children[],warnings?,siblings?[{id,name,type}]}.
// There is NO `nodeIds` key; node ids are id, children[] and siblings[].id. No person-edit fallback, ever.
import type { NativeHostFixture } from "./native-host-port.js";

export interface RenderResult {
  id: string; name: string; type: string; children: string[];
  nodes?: { id: string; name: string; type: string }[];
  nodesTruncated?: boolean;
  warnings?: unknown[]; siblings?: { id: string; name: string; type: string }[];
}
const RESULT_KEYS = new Set(["id", "name", "type", "children", "nodes", "nodesTruncated", "warnings", "siblings"]);
const SIBLING_KEYS = new Set(["id", "name", "type"]);
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const nonEmpty = (x: unknown): x is string => typeof x === "string" && x.length > 0;
const fail = (why: string): never => { throw new Error(`FIXTURE ERROR (not RED): render result ${why}`); };

/** Full finite validation of the copied result; returns the SAME object (no copy, no invented fields). */
export function parseRenderResult(value: unknown): RenderResult {
  if (!isObject(value)) return fail("is not a plain object");
  for (const key of Object.keys(value)) if (!RESULT_KEYS.has(key)) fail(`has unexpected key ${key}`);
  if (!nonEmpty(value.id) || typeof value.name !== "string" || !nonEmpty(value.type)) fail("id/name/type are invalid");
  if (!Array.isArray(value.children) || value.children.length > 10_000 || !value.children.every(nonEmpty)) fail("children are invalid");
  if (value.warnings !== undefined && !Array.isArray(value.warnings)) fail("warnings are invalid");
  const siblings = value.siblings;
  if (siblings !== undefined) {
    if (!Array.isArray(siblings) || siblings.length > 1_000) fail("siblings are invalid");
    for (const sibling of siblings as unknown[]) {
      if (!isObject(sibling) || Object.keys(sibling).some((k) => !SIBLING_KEYS.has(k))
        || !nonEmpty(sibling.id) || typeof sibling.name !== "string" || !nonEmpty(sibling.type)) fail("a sibling is invalid");
    }
  }
  const ids = renderNodeIds(value as unknown as RenderResult);
  if (new Set(ids).size !== ids.length) fail("repeats a node id");
  return value as unknown as RenderResult;
}
export const renderNodeIds = (result: RenderResult): string[] =>
  [result.id, ...result.children, ...(result.siblings ?? []).map((s) => s.id)];

/** Seeds one rectangle through the agent render path and verifies every returned id in a FULL host replica. */
export async function renderSeed(fx: NativeHostFixture): Promise<{ id: string; nodeIds: string[]; page: string; result: RenderResult }> {
  const result = parseRenderResult(
    await fx.tool("render", { jsx: '<Rect name="Seed" width={50} height={50} />', x: 10, y: 10 }, "agent:mcp:setup"));
  const nodeIds = renderNodeIds(result);
  const replica = await fx.readReplica();
  try {
    const page = replica.pages[0];
    if (!page) return fail("seed has no first page in the host replica");
    for (const id of nodeIds) if (!replica.graph.getNode(id)) fail(`node ${id} is absent from the host replica`);
    const node = replica.graph.getNode(result.id);
    if (!node || node.x !== 10 || node.y !== 10 || result.warnings?.length
      || replica.graph.closest(result.id, (n) => n.type === "CANVAS")?.id !== page)
      fail("seed is not at (10,10) on the first page, or reported warnings");
    return { id: result.id, nodeIds, page, result };
  } finally { replica.destroy(); }
}
