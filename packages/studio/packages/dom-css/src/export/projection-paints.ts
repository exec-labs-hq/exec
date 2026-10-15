import cssesc from 'cssesc'
import { fromUint8Array } from 'js-base64'

import type { Fill, SceneGraph, SceneNode } from '@exec-studio/scene-graph'

import type { DesignElement, DesignStyleDeclaration } from '../types'
import { fillToCSS } from './css'
import type { FieldCSS } from './projection-layout'
import type { ImageSourceResolver } from './projection'

function importedImageURL(node: SceneNode): string | undefined {
  return node.pluginData.find(
    (entry) => entry.pluginId === 'open-pencil-dom-css' && entry.key === 'image-source-url'
  )?.value
}

function sourceForFill(
  graph: SceneGraph,
  node: SceneNode,
  fill: Fill,
  imageSource: ImageSourceResolver | undefined
): string | undefined {
  if (fill.imageHash) {
    const source = imageSource?.(fill.imageHash)
    if (source) return source
    const bytes = graph.images.get(fill.imageHash)
    if (bytes) return `data:image/png;base64,${fromUint8Array(bytes)}`
  }
  return importedImageURL(node)
}

function imageBackground(fill: Fill, source: string): DesignStyleDeclaration {
  return {
    'background-image': `url(${cssesc(source, { quotes: 'double', wrap: true })})`,
    'background-size': fill.imageScaleMode === 'FIT' ? 'contain' : fill.imageScaleMode === 'TILE' ? 'auto' : 'cover',
    'background-position': 'center',
    'background-repeat': fill.imageScaleMode === 'TILE' ? 'repeat' : 'no-repeat',
    ...(fill.opacity < 1 ? { opacity: String(fill.opacity) } : {})
  }
}

function paintLayer(style: DesignStyleDeclaration, fill: Fill): DesignElement {
  return {
    type: 'element',
    tagName: 'div',
    attrs: { 'aria-hidden': 'true' },
    children: [],
    inlineStyle: {
      position: 'absolute',
      inset: '0',
      'z-index': '-1',
      'pointer-events': 'none',
      'border-radius': 'inherit',
      ...(fill.blendMode && fill.blendMode !== 'PASS_THROUGH'
        ? { 'mix-blend-mode': fill.blendMode.toLowerCase().replaceAll('_', '-') }
        : {}),
      ...style
    }
  }
}

interface BoxPaint {
  tagName: string
  attrs: Record<string, string>
  children: DesignElement[]
}

/** Visible fills draw bottom to top, matching the canvas renderer's forward iteration. */
export function projectPaints(
  graph: SceneGraph,
  node: SceneNode,
  style: DesignStyleDeclaration,
  css: FieldCSS,
  imageSource: ImageSourceResolver | undefined
): BoxPaint {
  const result: BoxPaint = {
    tagName: node.type === 'SECTION' ? 'section' : 'div', attrs: {}, children: []
  }
  const fills = node.fills
    .map((fill, index) => ({ fill, index }))
    .filter(({ fill }) => fill.visible && fill.opacity > 0)
  // URL-only imports may retain CSS background paints beneath their image.
  // A hidden IMAGE paint must stay hidden even when the original URL remains.
  if (!node.fills.some((fill) => fill.type === 'IMAGE') && importedImageURL(node)) {
    fills.push({
      index: 0,
      fill: { type: 'IMAGE', color: { r: 0, g: 0, b: 0, a: 0 }, opacity: 1, visible: true }
    })
  }
  const single = fills.length === 1 ? fills[0] : undefined
  const normal = !single?.fill.blendMode || ['NORMAL', 'PASS_THROUGH'].includes(single.fill.blendMode)
  if (single?.fill.type === 'SOLID' && normal) {
    const color = fillToCSS(single.fill)
    if (color) style['background-color'] = css(`fills/${single.index}/color`, color)
    return result
  }

  for (const { fill, index } of fills) {
    let paint: DesignStyleDeclaration
    if (fill.type === 'SOLID') {
      const color = fillToCSS(fill)
      if (!color) continue
      paint = { 'background-color': css(`fills/${index}/color`, color) }
    } else if (fill.type === 'IMAGE') {
      const source = sourceForFill(graph, node, fill, imageSource)
      if (!source) continue
      if (single && normal && fill.opacity === 1 && fill.imageScaleMode !== 'TILE' &&
        node.childIds.length === 0 && node.type !== 'SECTION') {
        result.tagName = 'img'
        result.attrs.src = source
        if (node.width > 0 && node.height > 0) style['aspect-ratio'] = `${node.width} / ${node.height}`
        style['object-fit'] = fill.imageScaleMode === 'FIT' ? 'contain' : 'cover'
        return result
      }
      paint = imageBackground(fill, source)
    } else continue
    result.children.push(paintLayer(paint, fill))
  }

  if (result.children.length > 0) {
    // Negative paint layers stay above the box background and below every content child.
    // Isolation confines them to this node, including when a content child is unpositioned.
    style.position ??= 'relative'
    style.isolation = 'isolate'
  }
  return result
}
