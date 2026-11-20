import * as Y from 'yjs'

export interface ProjectDoc {
  doc: Y.Doc
  meta: Y.Map<unknown>
  pages: Y.Array<string>
  nodes: Y.Map<Y.Map<unknown>>
  variables: Y.Map<Y.Map<unknown>>
  collections: Y.Map<Y.Map<unknown>>
  media: Y.Map<Y.Map<unknown>>
  generations: Y.Map<Y.Map<unknown>>
  settings: Y.Map<unknown>
}

export interface ProjectInit {
  id: string
  title: string
  createdAt?: string
  imageModel?: string
}

export function projectDocFrom(doc: Y.Doc): ProjectDoc {
  return {
    doc,
    meta: doc.getMap('meta'),
    pages: doc.getArray('pages'),
    nodes: doc.getMap('nodes'),
    variables: doc.getMap('variables'),
    collections: doc.getMap('collections'),
    media: doc.getMap('media'),
    generations: doc.getMap('generations'),
    settings: doc.getMap('settings')
  }
}

export function createProjectDoc(init: ProjectInit): ProjectDoc {
  if (!init.id || !init.title || init.title.length > 256) {
    throw new Error('Project id and title are required; title must be at most 256 characters')
  }
  const createdAt = init.createdAt ?? new Date().toISOString()
  if (!Number.isFinite(Date.parse(createdAt))) throw new Error('Project creation date is invalid')
  const project = projectDocFrom(new Y.Doc())
  project.doc.transact(() => {
    for (const [key, value] of Object.entries({
      schema: 1,
      id: init.id, title: init.title, createdAt, updatedAt: createdAt
    })) project.meta.set(key, value)
    project.settings.set('models', { image: init.imageModel ?? 'openrouter:google/gemini-3-pro-image' })
    project.settings.set('params', { image: { resolution: '2K', aspect_ratio: '1:1' } })
  })
  return project
}
