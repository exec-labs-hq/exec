import { fitEnclosingGroups, type SceneGraph } from "@exec-studio/scene-graph";

/**
 * Refits every group that holds layers to those layers. A group saved before groups were fitted at creation
 * can still carry the default size of a new group, smaller than the image inside it, so its selection box
 * would not match what is drawn. The fit moves no layer on the canvas, and it is a no-op for a group that
 * already fits. A group with no layers is skipped, because fitting it would delete it and nothing is
 * deleted when a canvas opens.
 */
export function fitStaleGroups(graph: SceneGraph): void {
  const groups: string[] = [];
  for (const node of graph.getAllNodes())
    if (node.type === "GROUP" && node.childIds.length > 0) groups.push(node.id);
  fitEnclosingGroups(graph, groups);
}
