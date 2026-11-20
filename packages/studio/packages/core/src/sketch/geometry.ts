import type { SceneNode, Vector } from '@exec-studio/scene-graph'

export const MAX_SKETCH_POINTS = 2048

/** Studio's LINE layers start at their origin and use width and rotation for the second point. */
export function sketchLine(start: Vector, end: Vector): Pick<SceneNode, 'x' | 'y' | 'width' | 'height' | 'rotation'> {
  const dx = end.x - start.x
  const dy = end.y - start.y
  return { x: start.x, y: start.y, width: Math.hypot(dx, dy), height: 0, rotation: Math.atan2(dy, dx) * 180 / Math.PI }
}

export function sketchPath(points: readonly Vector[]): Partial<SceneNode> {
  let left = points[0].x
  let right = left
  let top = points[0].y
  let bottom = top
  for (const { x, y } of points) {
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  const vertices = points.map(({ x, y }) => ({ x: x - left, y: y - top }))
  const segments = vertices.slice(1).map((_, index) => ({
    start: index, end: index + 1,
    tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 }
  }))
  return {
    x: left, y: top, width: right - left, height: bottom - top,
    vectorNetwork: { vertices, segments, regions: [] }
  }
}

/** Jitter only interior points. The fixed sequence makes previews and document exports agree. */
export function roughSketchPoints<T extends Vector>(points: readonly T[], roughness = 0): readonly T[] {
  if (!(roughness > 0)) return points
  return points.map((point, index) => {
    if (index === 0 || index === points.length - 1) return point
    const noise = (seed: number) => ((Math.imul(index + 1, seed) >>> 0) % 1021) / 510 - 1
    return { ...point, x: point.x + noise(2654435761) * roughness, y: point.y + noise(1597334677) * roughness }
  })
}
