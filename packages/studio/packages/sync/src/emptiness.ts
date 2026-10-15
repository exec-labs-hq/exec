import { createProjectGraph } from './project-graph'
import type { ProjectDoc } from './project-doc'

/**
 * True when a project holds nothing a person made: no layer on any page, no media and no image generation
 * (a pending generation counts, because it will land in the project). A title change alone is not content.
 * The page nodes and the document root every project starts with are structure, not layers.
 */
export function isProjectEmpty(project: ProjectDoc): boolean {
  if (project.media.size > 0 || project.generations.size > 0) return false
  const graph = createProjectGraph(project)
  for (const node of graph.getAllNodes()) {
    if (node.type !== 'CANVAS' && node.id !== graph.rootId) return false
  }
  return true
}
