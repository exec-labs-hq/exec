import type { SceneGraph, SceneNode, Vector } from '@exec-studio/scene-graph'
import { getWorldMatrix, getParentWorldMatrix } from '@exec-studio/scene-graph/coordinate'
import Matrix from '@exec-studio/scene-graph/matrix'
import { readPluginData, withPluginData } from '@exec-studio/scene-graph/plugin-data/field'
import { OPEN_PENCIL_PLUGIN_DATA } from '@exec-studio/scene-graph/plugin-data/fields'

import { sketchLine } from './geometry'

type Bindings = { start: string | null; end: string | null }
const field = OPEN_PENCIL_PLUGIN_DATA.sketchBindings

export function sketchBindings(node: Pick<SceneNode, 'type' | 'pluginData'>): Bindings | undefined {
  return node.type === 'LINE' ? readPluginData(node.pluginData, field) : undefined
}

export function sketchBindingPatch(
  node: Pick<SceneNode, 'pluginData'>,
  bindings: Bindings,
  strokeCap: SceneNode['strokeCap'] = 'ARROW_LINES'
): Pick<SceneNode, 'pluginData' | 'strokeCap'> {
  return { pluginData: withPluginData(node.pluginData, field, bindings), strokeCap }
}

export function sketchBindingTarget(node: SceneNode | null | undefined): node is SceneNode {
  return !!node && (node.type === 'RECTANGLE' || node.type === 'ELLIPSE' || node.type === 'TEXT'
    || node.type === 'FRAME' || node.type === 'SECTION' || node.type === 'POLYGON' || node.type === 'STAR')
}

export function hasBoundSketchEndpoints(node: SceneNode | undefined): boolean {
  const bindings = node && sketchBindings(node)
  return Boolean(bindings?.start || bindings?.end)
}

/** A copy binds to copied shapes only, retaining absolute endpoints for uncopied targets. */
export function remapSketchBindings(
  graph: SceneGraph,
  duplicates: readonly { source: SceneNode; copy: SceneNode }[]
): void {
  const ids = new Map(duplicates.map(({ source, copy }) => [source.id, copy.id]))
  for (const { copy } of duplicates) {
    const current = graph.getNode(copy.id)
    if (!current) continue
    const anchors = sketchBindings(current)
    if (!anchors) continue
    graph.updateNode(copy.id, sketchBindingPatch(current, {
      start: anchors.start ? ids.get(anchors.start) ?? null : null,
      end: anchors.end ? ids.get(anchors.end) ?? null : null
    }, current.strokeCap))
  }
}

function mapPoint(transform: ReturnType<typeof Matrix.identity>, point: Vector): Vector {
  const [x, y] = Matrix.mapPoints(transform, [point.x, point.y])
  return { x, y }
}

function center(node: SceneNode, graph: SceneGraph) {
  return mapPoint(getWorldMatrix(node, graph), { x: node.width / 2, y: node.height / 2 })
}

function edge(node: SceneNode | undefined, toward: Vector, fallback: Vector, graph: SceneGraph) {
  if (!node || !node.width || !node.height) return fallback
  const transform = getWorldMatrix(node, graph)
  const inverse = Matrix.invert(transform)
  if (!inverse) return fallback
  const local = mapPoint(inverse, toward)
  const halfX = node.width / 2
  const halfY = node.height / 2
  const dx = local.x - halfX || (local.y === halfY ? 1 : 0)
  const dy = local.y - halfY
  const factor = node.type === 'ELLIPSE'
    ? Math.hypot(dx / halfX, dy / halfY)
    : node.type === 'POLYGON' && node.pointCount === 4
      ? Math.abs(dx / halfX) + Math.abs(dy / halfY)
      : Math.max(Math.abs(dx / halfX), Math.abs(dy / halfY))
  return mapPoint(transform, { x: halfX + dx / factor, y: halfY + dy / factor })
}

/** The changed node IDs for each page to refresh. `undefined` refreshes every arrow on that page. */
export type ConnectorPages = ReadonlyMap<string, ReadonlySet<string> | undefined>

function pageOf(graph: SceneGraph, node: SceneNode): string | undefined {
  for (let current: SceneNode | undefined = node; current; current = graph.getNode(current.parentId ?? '')) {
    if (current.type === 'CANVAS') return current.id
  }
}

/**
 * Refresh derived arrow coordinates for several pages in one pass over the graph. Missing targets keep
 * their last position and can reconnect if an undo restores the target with its original identity.
 */
export function refreshSketchConnectorPages(graph: SceneGraph, pages: ConnectorPages): void {
  if (!pages.size) return
  for (const arrow of graph.nodes.values()) {
    const bindings = sketchBindings(arrow)
    const page = bindings && pageOf(graph, arrow)
    if (!bindings || !page || !pages.has(page)) continue
    const affectedIds = pages.get(page)
    const affected = (id: string | null): boolean => {
      if (!affectedIds) return true
      for (let node = id ? graph.getNode(id) : undefined; node; node = graph.getNode(node.parentId ?? '')) {
        if (affectedIds.has(node.id)) return true
      }
      // A deleted target is gone from the graph but still changed the arrow.
      return id !== null && affectedIds.has(id)
    }
    if (!affected(arrow.id) && !affected(bindings.start) && !affected(bindings.end)) continue
    const target = (id: string | null) => {
      const node = id === null ? undefined : graph.getNode(id)
      return sketchBindingTarget(node) && graph.isDescendant(node.id, page) ? node : undefined
    }
    const from = target(bindings.start)
    const to = target(bindings.end)
    if (!from && !to) continue
    const world = getWorldMatrix(arrow, graph)
    const parent = graph.getNode(arrow.parentId ?? '')
    const inverse = Matrix.invert(getParentWorldMatrix(parent, graph))
    if (!inverse) continue
    const start = mapPoint(world, { x: 0, y: 0 })
    const end = mapPoint(world, { x: arrow.width, y: 0 })
    const nextStart = edge(from, to ? center(to, graph) : end, start, graph)
    const nextEnd = edge(to, from ? center(from, graph) : start, end, graph)
    const next = sketchLine(mapPoint(inverse, nextStart), mapPoint(inverse, nextEnd))
    if (Object.entries(next).some(([key, value]) =>
      Math.abs(arrow[key as keyof typeof next] - value) > 1e-7
    ) || arrow.flipX || arrow.flipY) {
      graph.updateNode(arrow.id, { ...next, flipX: false, flipY: false })
    }
  }
}

export function refreshSketchConnectors(graph: SceneGraph, page: string, affectedIds?: ReadonlySet<string>): void {
  refreshSketchConnectorPages(graph, new Map([[page, affectedIds]]))
}
