import type { SceneGraph, SceneNode } from '@exec-studio/scene-graph'

/** Corner radii in the order Skia expects: top left, top right, bottom right, bottom left. */
export type CornerRadii = readonly [number, number, number, number]

/** Layers this close to a corner count as touching it, in node units. */
const EDGE_TOLERANCE = 0.5

function radiiOf(node: SceneNode): CornerRadii {
  if (node.independentCorners) {
    return [node.topLeftRadius, node.topRightRadius, node.bottomRightRadius, node.bottomLeftRadius]
  }
  return [node.cornerRadius, node.cornerRadius, node.cornerRadius, node.cornerRadius]
}

/**
 * A group is only the bounds of what it holds, so its outline should hug the same corners: where a
 * rounded layer reaches a corner of the group, the group's outline takes that layer's radius there.
 * Rotated layers do not sit on the group's axes, so they are skipped. Returns null when every
 * corner is square, so the caller draws a plain rectangle.
 */
export function groupCornerRadii(graph: SceneGraph, group: SceneNode): CornerRadii | null {
  const radii: [number, number, number, number] = [0, 0, 0, 0]
  const near = (a: number, b: number) => Math.abs(a - b) <= EDGE_TOLERANCE
  for (const id of group.childIds) {
    const child = graph.getNode(id)
    if (!child || child.rotation !== 0) continue
    const own = radiiOf(child)
    const left = near(child.x, 0)
    const top = near(child.y, 0)
    const right = near(child.x + child.width, group.width)
    const bottom = near(child.y + child.height, group.height)
    if (left && top) radii[0] = Math.max(radii[0], own[0])
    if (right && top) radii[1] = Math.max(radii[1], own[1])
    if (right && bottom) radii[2] = Math.max(radii[2], own[2])
    if (left && bottom) radii[3] = Math.max(radii[3], own[3])
  }
  return radii.some((radius) => radius > 0) ? radii : null
}
