import type { SceneGraph } from '@exec-studio/scene-graph'
import { siblingOrderKeys } from '@exec-studio/scene-graph/order-keys'
import type { LayerTree } from '../tree/layer-tree'
import { markTreeFormat, randomKeySuffix, readPage, writeOrderKey, writePage, writeParentEntry, type YMeta, type YNodes } from './fields'
import type { LocalEdit, SharedTree } from './sync'

/**
 * Writes where this peer put the layers an edit placed: a parent entry with a new counter for
 * each layer whose parent changed, the same for displaced layers on the paths the moves touched
 * (so a move cannot pull another layer back into a parent it was kept out of), the page of each
 * moved layer and of the layers under it, and order keys between each placed layer's
 * neighbours. Call inside the edit's transaction.
 */
export function writeLocalPlacement(
  shared: SharedTree,
  graph: SceneGraph,
  ynodes: YNodes,
  meta: YMeta,
  edit: LocalEdit
): void {
  const { moved, pathStarts } = findMoves(shared, graph, ynodes, edit)
  recordMoves(shared, graph, ynodes, meta, moved, pathStarts)
  writePages(graph, ynodes, moved)

  const keyed = new Set([...edit.placed, ...moved])
  const parents = new Set(edit.reordered)
  for (const id of keyed) {
    const parentId = graph.getNode(id)?.parentId
    if (parentId) parents.add(parentId)
  }
  for (const parentId of parents) writeSiblingKeys(shared.tree, graph, ynodes, parentId, keyed)
}

/** Layers the edit left under a parent other than the shared tree's, and the paths they touch. */
function findMoves(shared: SharedTree, graph: SceneGraph, ynodes: YNodes, edit: LocalEdit) {
  const { tree } = shared
  const candidates = new Set([...edit.placed, ...edit.changed])
  for (const parentId of edit.reordered) {
    for (const childId of graph.getNode(parentId)?.childIds ?? []) candidates.add(childId)
  }
  const moved: string[] = []
  const pathStarts: (string | null | undefined)[] = [...edit.previousParents]
  for (const id of candidates) {
    const parentId = graph.getNode(id)?.parentId
    if (!parentId || !ynodes.has(id)) continue
    if (!tree.has(id) || tree.parentOf(id) !== parentId) {
      moved.push(id)
      pathStarts.push(tree.parentOf(id), parentId)
    }
  }
  return { moved, pathStarts }
}

/**
 * Gives every moved layer a parent entry with one new counter, and re-records displaced layers
 * on the touched paths under their current parent, as Evan Wallace's algorithm does, so this
 * move cannot pull them back into a parent they were kept out of.
 */
function recordMoves(
  shared: SharedTree,
  graph: SceneGraph,
  ynodes: YNodes,
  meta: YMeta,
  moved: readonly string[],
  pathStarts: readonly (string | null | undefined)[]
): void {
  const { tree } = shared
  const movedIds = new Set(moved)
  const kept = tree.displacedAncestors(pathStarts).filter((id) => !movedIds.has(id))
  if (moved.length === 0 && kept.length === 0) return
  const counter = shared.clock.next(meta, tree.maxCounter)
  const placements = [
    ...kept.map((id) => [id, tree.parentOf(id)] as const),
    ...moved.map((id) => [id, graph.getNode(id)?.parentId] as const)
  ]
  for (const [id, parentId] of placements) {
    const ynode = ynodes.get(id)
    if (!parentId || !ynode) continue
    writeParentEntry(ynode, parentId, counter)
    tree.placeLocally(id, parentId, counter)
  }
  markTreeFormat(meta)
}

/** The page a layer sits on, or undefined for the root and the pages themselves. */
export function pageOf(graph: SceneGraph, layerId: string): string | undefined {
  if (graph.getNode(layerId)?.type === 'CANVAS') return undefined
  return graph.closest(layerId, (node) => node.type === 'CANVAS')?.id
}

/** Records the page of each moved layer and, when it changed, of every layer under it. */
function writePages(graph: SceneGraph, ynodes: YNodes, moved: readonly string[]): void {
  for (const id of moved) {
    const pageId = pageOf(graph, id)
    if (pageId === undefined) continue
    const stack = [id]
    for (let layerId = stack.pop(); layerId !== undefined; layerId = stack.pop()) {
      const ynode = ynodes.get(layerId)
      if (!ynode || readPage(ynode) === pageId) continue
      writePage(ynode, pageId)
      stack.push(...(graph.getNode(layerId)?.childIds ?? []))
    }
  }
}

/** Keys a parent's children in their local order, re-keying only the layers that need it. */
function writeSiblingKeys(
  tree: LayerTree,
  graph: SceneGraph,
  ynodes: YNodes,
  parentId: string,
  keyed: ReadonlySet<string>
): void {
  const children = (graph.getNode(parentId)?.childIds ?? []).filter(
    (id) => tree.parentOf(id) === parentId && ynodes.has(id)
  )
  const keys = siblingOrderKeys(
    children.map((id) => (keyed.has(id) ? undefined : tree.orderKeyOf(id))),
    { suffix: randomKeySuffix }
  )
  children.forEach((id, index) => {
    const key = keys[index]
    const ynode = ynodes.get(id)
    if (!ynode || tree.orderKeyOf(id) === key) return
    writeOrderKey(ynode, key)
    tree.setOrderKey(id, key)
  })
}

