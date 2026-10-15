import * as v from "valibot";
import { defineTool } from "@exec-studio/core/tools";
import { queryByXPath } from "@exec-studio/core/xpath";
import { executeCopied } from "./copied";
import { id, name } from "./primitives";

const MAX_NODES = 400;
const MAX_QUERY = 200;
const TREE_DEPTH = 4;

interface TreeEntry {
  id: string;
  type: string;
  name: string;
  w: number;
  h: number;
  children?: TreeEntry[];
}
interface FlatNode {
  id: string;
  name: string;
  type: string;
  width: number;
  height: number;
  parentId: string | null;
}

/** Pre-order flatten, so one read lists every id with its parent and the agent never probes node by node. */
function flatten(entries: readonly TreeEntry[], parentId: string | null, out: FlatNode[]) {
  for (const entry of entries) {
    out.push({
      id: entry.id,
      name: entry.name,
      type: entry.type,
      width: entry.w,
      height: entry.h,
      parentId,
    });
    if (entry.children) flatten(entry.children, entry.id, out);
  }
}

export const readCanvasTree = defineTool({
  name: "read_canvas_tree",
  description:
    "Every node id, name, type, size and parent under a page or node, in one bounded list.",
  execution: { kind: "sync", mutation: "none" },
  input: v.strictObject({
    root: v.optional(id),
    depth: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(6))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_NODES))),
  }),
  execute: (figma, { root, depth, limit }) => {
    const tree = executeCopied(figma, "get_page_tree", {
      depth: depth ?? TREE_DEPTH,
      ...(root === undefined ? {} : { root_id: root }),
    }) as { children?: TreeEntry[]; tree?: TreeEntry | null };
    const nodes: FlatNode[] = [];
    flatten(tree.children ?? (tree.tree ? [tree.tree] : []), null, nodes);
    const max = limit ?? MAX_NODES;
    return { nodes: nodes.slice(0, max), truncated: nodes.length > max };
  },
});

export const describeCanvasNodes = defineTool({
  name: "describe_canvas_nodes",
  description: "Describe several nodes in one call.",
  execution: { kind: "sync", mutation: "none" },
  input: v.strictObject({
    ids: v.pipe(v.array(id), v.minLength(1), v.maxLength(100)),
  }),
  execute: (figma, { ids }) => executeCopied(figma, "describe", { ids }),
});

/** An XPath string literal for any text: quote with whichever quote it lacks, else concat(). */
export function xpathLiteral(text: string): string {
  if (!text.includes("'")) return `'${text}'`;
  if (!text.includes('"')) return `"${text}"`;
  return `concat(${text.split("'").map((part) => `'${part}'`).join(`, "'", `)})`;
}

const NODE_TYPES = [
  "FRAME", "RECTANGLE", "ELLIPSE", "TEXT", "LINE", "STAR", "POLYGON", "SECTION",
  "GROUP", "COMPONENT", "INSTANCE", "VECTOR",
] as const;

export const queryCanvasNodes = defineTool({
  name: "query_canvas_nodes",
  description: "Find nodes by XPath, or by name and type, on the current page.",
  execution: { kind: "async", mutation: "none" },
  input: v.strictObject({
    xpath: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(4096))),
    name: v.optional(name),
    type: v.optional(v.picklist(NODE_TYPES)),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_QUERY))),
  }),
  execute: async (figma, args) => {
    // defineTool needs a plain strictObject, so the either-or rule is enforced here, before any search.
    const byXPath = args.xpath !== undefined;
    const byFields = args.name !== undefined || args.type !== undefined;
    if (byXPath === byFields)
      throw new Error("Give an xpath, or a name and/or type");
    const selector =
      args.xpath ??
      `//${args.type ?? "*"}${args.name === undefined ? "" : `[@name=${xpathLiteral(args.name)}]`}`;
    const found = await queryByXPath(figma.graph, selector, {
      page: figma.currentPage.name,
      limit: args.limit ?? MAX_QUERY,
    });
    return {
      count: found.length,
      nodes: found.map((node) => ({ id: node.id, name: node.name, type: node.type })),
    };
  },
});
