import { readIcon, type SceneGraph, type SceneNode } from "@exec-studio/scene-graph";
import {
  finishRenderPlacement,
  resolveRenderPlacement,
} from "@exec-studio/core/design-jsx/placement";
import { renderSandbox } from "@exec-studio/tools";

/** The roots a render produced, typed from the sandbox so the host needs no dependency on the renderer. */
type RenderRoots = Awaited<ReturnType<typeof renderSandbox>>["roots"];

/** Largest id list one render returns; the page-tree read covers anything beyond it. */
const MAX_LISTED_NODES = 300;

/**
 * The layers this render made, in document order, read from the laid-out graph.
 * - Only the rendered roots and their descendants: the document and page nodes the sandbox also reports
 *   because their child lists changed are not layers the agent can edit.
 * - An icon is one layer: its drawing paths are an implementation detail that would otherwise use up the
 *   cap and push real layers out of the list.
 * - Sizes come from the graph after layout. The sandbox's copies still hold the placeholder size a node
 *   has before auto layout runs, which reads as a wrong `hug` or `fill` size.
 * Returns at most one layer past the listing cap.
 */
function renderedLayers(graph: SceneGraph, roots: RenderRoots): SceneNode[] {
  const layers: SceneNode[] = [];
  const visit = (id: string) => {
    // One past the cap is enough to report `nodesTruncated`; stopping there bounds the walk.
    if (layers.length > MAX_LISTED_NODES) return;
    const node = graph.getNode(id);
    if (!node) return;
    layers.push(node);
    if (readIcon(node)) return;
    for (const childId of node.childIds) visit(childId);
  };
  for (const root of roots) visit(root.id);
  return layers;
}

/**
 * Every layer the render made, flat, so the agent can target nested layers (image wells, text) by real id
 * instead of probing the page node by node. Additive: the original result fields are untouched.
 */
function withNodeList(result: unknown, layers: readonly SceneNode[]) {
  if (!result || typeof result !== "object") return result;
  return {
    ...result,
    nodes: layers.slice(0, MAX_LISTED_NODES).map((node) => ({
      id: node.id,
      name: node.name,
      type: node.type,
      width: node.width,
      height: node.height,
      parentId: node.parentId,
    })),
    nodesTruncated: layers.length > MAX_LISTED_NODES,
  };
}

export async function renderCandidate(
  graph: SceneGraph,
  pageId: string,
  args: Record<string, unknown>,
) {
  const placement = resolveRenderPlacement(graph, args, pageId);
  const output = await renderSandbox(graph, pageId, args);
  for (const node of output.nodes) {
    const {
      parentId: _parent,
      childIds: _children,
      textPicture: _picture,
      ...fields
    } = node;
    if (graph.getNode(node.id)) graph.updateNode(node.id, fields);
    else graph.createNodeWithId(node.id, node.type, null, fields);
  }
  for (const node of output.nodes)
    if (node.parentId && graph.getNode(node.id)?.parentId !== node.parentId)
      graph.reparentNode(node.id, node.parentId);
  for (const node of output.nodes)
    node.childIds.forEach((id, index) =>
      graph.reorderChild(id, node.id, index),
    );
  finishRenderPlacement(graph, output.roots, placement);
  return withNodeList(output.result, renderedLayers(graph, output.roots));
}
