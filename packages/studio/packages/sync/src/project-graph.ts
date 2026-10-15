import { SceneGraph } from '@exec-studio/scene-graph'
import { decodeNodeFromYjs } from './codec'
import { readGraphTables } from './graph-tables'
import type { ProjectDoc } from './project-doc'
import { readRoot } from './shared-tree/fields'
import { applySharedTree, createSharedTree } from './shared-tree/sync'

/** Keep the Figma-compatible uint32 session/counter shape without global mutable id state. */
function projectIdGenerator(project: ProjectDoc): () => string {
  const random = new Uint32Array(1)
  crypto.getRandomValues(random)
  const session = random[0]
  let local = 1
  return () => {
    while (local <= 0xffffffff) {
      const id = `${session}:${local++}`
      if (!project.nodes.has(id) && !project.variables.has(id) && !project.collections.has(id)) return id
    }
    throw new Error('The project id session is exhausted')
  }
}

export function createProjectGraph(project: ProjectDoc): SceneGraph {
  const graph = new SceneGraph(projectIdGenerator(project))
  if (project.nodes.size === 0) return graph
  const rootId = readRoot(project.meta)
  if (!rootId || !project.nodes.has(rootId)) throw new Error('The project root is missing')
  graph.nodes.clear()
  graph.rootId = rootId
  graph.applyImportedStateDuring(() => {
    for (const [id, node] of project.nodes) {
      const props = decodeNodeFromYjs(node)
      if (!props.type) throw new Error(`The project node ${id} has no type`)
      graph.createNodeWithId(id, props.type, null, { ...props, childIds: [] })
    }
    const shared = createSharedTree(project.doc, () => graph, () => project.nodes)
    applySharedTree(shared, graph, project.nodes, project.meta, project.nodes.keys(), [])
    readGraphTables(project, graph)
  })
  return graph
}
