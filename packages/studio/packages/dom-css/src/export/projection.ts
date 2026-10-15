import { readIcon, type SceneGraph, type SceneNode } from '@exec-studio/scene-graph'

import { DesignTokens, type CSSModes } from '../tokens/references'
import type { DesignDocument, DesignElement, DesignNode, DesignStyleDeclaration } from '../types'
import type { FieldCSS } from './projection-layout'
import { projectPaints } from './projection-paints'
import { styleFromSceneNode, styleFromTextNode } from './projection-style'

/**
 * Draws a vector-shaped layer as an inline `<svg>` element sized to the layer, from the
 * engine's own SVG export. dom-css cannot depend on that engine, so it comes in as an option.
 */
export type VectorElementRenderer = (
  graph: SceneGraph,
  node: SceneNode,
  imageSource?: ImageSourceResolver
) => DesignElement | null

/** The URL of an image paint, or undefined to inline its bytes. */
export type ImageSourceResolver = (hash: string) => string | undefined

export interface SceneGraphToDesignOptions {
  rootId?: string
  includeSourceIds?: boolean
  /** Write variable-bound values as `var(--name)` where CSS resolves them as drawn. Default true. */
  tokens?: boolean
  /** Vector, boolean, star, polygon, and icon layers as inline SVG; without it they project as boxes. */
  vectorElement?: VectorElementRenderer
  /** The URL for an image fill, including backgrounds and SVG paints; otherwise inline its bytes. */
  imageSource?: ImageSourceResolver
  /** Hidden layers to project as shown, such as the tab panels a component reveals itself. */
  shown?: ReadonlySet<string>
}

/** Layers whose shape only paths describe, which CSS boxes cannot draw. */
const VECTOR_SHAPES = new Set<SceneNode['type']>(['VECTOR', 'BOOLEAN_OPERATION', 'STAR', 'POLYGON'])

/** What a box draws itself, which the SVG of a vector layer draws instead. */
const BOX_PAINT = /^(background|border|box-shadow|outline|filter)/

function nodeChildren(graph: SceneGraph, node: SceneNode): SceneNode[] {
  return node.childIds
    .map((id) => graph.getNode(id))
    .filter((child): child is SceneNode => child !== undefined)
}

interface ProjectionContext {
  graph: SceneGraph
  includeSourceIds: boolean
  tokens: DesignTokens | undefined
  vectorElement: VectorElementRenderer | undefined
  imageSource: ImageSourceResolver | undefined
  shown: ReadonlySet<string> | undefined
}

/**
 * A vector layer as the renderer's `<svg>`, placed where the layer's box would be: its
 * position, size, opacity, and transform stay, and its paint is the SVG's, not the box's.
 */
function vectorDesignNode(
  context: ProjectionContext,
  node: SceneNode,
  attrs: Record<string, string>,
  style: DesignStyleDeclaration
): DesignElement | null {
  const drawn = context.vectorElement?.(context.graph, node, context.imageSource)
  if (!drawn) return null
  const placement = Object.fromEntries(
    Object.entries(style).filter(([property]) => !BOX_PAINT.test(property))
  )
  return {
    ...drawn,
    attrs: { ...drawn.attrs, ...attrs },
    inlineStyle: { ...drawn.inlineStyle, ...placement },
    sourceSceneNodeId: node.id,
    sourceSceneNode: node
  }
}

function sceneNodeToDesignNode(
  context: ProjectionContext,
  node: SceneNode,
  inherited: CSSModes,
  root: boolean
): DesignNode | null {
  if ((!node.visible && !context.shown?.has(node.id)) || node.internalOnly) return null
  const { graph, includeSourceIds, imageSource, tokens } = context
  const parent = node.parentId ? graph.getNode(node.parentId) : undefined
  const entered = tokens?.enter(node, inherited, root)
  const modes = entered?.modes ?? inherited
  const attrs = {
    ...(includeSourceIds ? { 'data-open-pencil-node-id': node.id } : {}),
    ...entered?.attrs
  }
  const css: FieldCSS = (field, literal) => tokens?.reference(node, field, modes) ?? literal

  if (node.type === 'TEXT') {
    return {
      type: 'element',
      tagName: 'span',
      attrs,
      inlineStyle: styleFromTextNode(node, parent, css),
      sourceSceneNodeId: node.id,
      sourceSceneNode: node,
      children: [{ type: 'text', text: node.text }]
    }
  }

  // An icon is one drawing, however many paths it has.
  if (VECTOR_SHAPES.has(node.type) || readIcon(node)) {
    const vector = vectorDesignNode(context, node, attrs, styleFromSceneNode(node, parent, css))
    if (vector) return vector
  }

  const children = nodeChildren(graph, node)
    .map((child) => sceneNodeToDesignNode(context, child, modes, false))
    .filter((child): child is DesignNode => child !== null)

  if (node.type === 'CANVAS') {
    return {
      type: 'element',
      tagName: 'main',
      attrs,
      sourceSceneNodeId: node.id,
      sourceSceneNode: node,
      children
    }
  }

  const style = styleFromSceneNode(node, parent, css)
  const paint = projectPaints(graph, node, style, css, imageSource)
  return {
    type: 'element',
    tagName: paint.tagName,
    attrs: { ...attrs, ...paint.attrs },
    inlineStyle: style,
    sourceSceneNodeId: node.id,
    sourceSceneNode: node,
    children: [...paint.children, ...children]
  }
}

function projectionContext(
  graph: SceneGraph,
  { includeSourceIds = true, tokens = true, vectorElement, imageSource, shown }: SceneGraphToDesignOptions
): ProjectionContext {
  return {
    graph,
    includeSourceIds,
    tokens: tokens ? new DesignTokens(graph) : undefined,
    vectorElement,
    imageSource,
    shown
  }
}

export function sceneGraphToDesignDocument(
  graph: SceneGraph,
  options: SceneGraphToDesignOptions = {}
): DesignDocument {
  const root = graph.getNode(options.rootId ?? graph.rootId)
  const context = projectionContext(graph, options)
  const modes = context.tokens?.defaultModes() ?? new Map<string, string>()
  const children = root
    ? nodeChildren(graph, root)
        .map((child) => sceneNodeToDesignNode(context, child, modes, true))
        .filter((child): child is DesignNode => child !== null)
    : []

  return { type: 'document', sourceGraph: graph, tokens: context.tokens, children }
}

/** Project one node, including its own box, instead of the children of a root. */
export function sceneNodeToDesignDocument(
  graph: SceneGraph,
  nodeId: string,
  options: Omit<SceneGraphToDesignOptions, 'rootId'> = {}
): DesignDocument {
  const node = graph.getNode(nodeId)
  const context = projectionContext(graph, options)
  const modes = context.tokens?.defaultModes() ?? new Map<string, string>()
  const projected = node ? sceneNodeToDesignNode(context, node, modes, true) : null
  return {
    type: 'document',
    sourceGraph: graph,
    tokens: context.tokens,
    children: projected ? [projected] : []
  }
}

export type { SceneGraphToDesignOptions as ToDesignDocumentOptions }
