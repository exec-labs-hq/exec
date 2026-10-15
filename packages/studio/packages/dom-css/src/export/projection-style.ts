import type { SceneNode } from '@exec-studio/scene-graph'
import { BLACK } from '@exec-studio/scene-graph/constants'
import { resolveNodeTextDirection } from '@exec-studio/scene-graph/text-direction'

import type { DesignStyleDeclaration } from '../types'
import { cssColor, dropShadowToCSS, effectsToCSS, fillToCSS, strokeColorToCSS } from './css'
import { addGridContainer } from './grid'
import {
  addFlexGap,
  addLayoutChild,
  addPadding,
  addPositioning,
  addSize,
  addSizeConstraints,
  alignToCSS,
  justifyContentToCSS,
  px,
  type FieldCSS
} from './projection-layout'

function textCaseToCSS(value: SceneNode['textCase']): string | undefined {
  if (value === 'UPPER') return 'uppercase'
  if (value === 'LOWER') return 'lowercase'
  if (value === 'TITLE') return 'capitalize'
  return undefined
}

function addCornerRadii(style: DesignStyleDeclaration, node: SceneNode, css: FieldCSS): void {
  if (node.type === 'ELLIPSE') {
    style['border-radius'] = '50%'
    return
  }
  if (node.independentCorners) {
    const corners = [
      ['border-top-left-radius', 'topLeftRadius', node.topLeftRadius],
      ['border-top-right-radius', 'topRightRadius', node.topRightRadius],
      ['border-bottom-right-radius', 'bottomRightRadius', node.bottomRightRadius],
      ['border-bottom-left-radius', 'bottomLeftRadius', node.bottomLeftRadius]
    ] as const
    for (const [property, field, radius] of corners)
      if (radius > 0) style[property] = css(field, px(radius))
    return
  }

  if (node.cornerRadius > 0) style['border-radius'] = css('cornerRadius', px(node.cornerRadius))
}

function addStroke(style: DesignStyleDeclaration, node: SceneNode, css: FieldCSS): void {
  const stroke = node.strokes.at(0)
  const literalColor = strokeColorToCSS(stroke)
  if (!literalColor || !stroke) return
  const color = css('strokes/0/color', literalColor)
  const borderStyle = node.dashPattern.length > 0 ? 'dashed' : 'solid'
  if (!node.independentStrokeWeights) {
    style.border = `${css('strokeWeight', px(stroke.weight))} solid ${color}`
    if (borderStyle !== 'solid') style['border-style'] = borderStyle
    return
  }

  style['border-style'] = borderStyle
  style['border-color'] = color
  style['border-top-width'] = css('borderTopWeight', px(node.borderTopWeight))
  style['border-right-width'] = css('borderRightWeight', px(node.borderRightWeight))
  style['border-bottom-width'] = css('borderBottomWeight', px(node.borderBottomWeight))
  style['border-left-width'] = css('borderLeftWeight', px(node.borderLeftWeight))
}

export function styleFromSceneNode(
  node: SceneNode,
  parent: SceneNode | undefined,
  css: FieldCSS
): DesignStyleDeclaration {
  const style: DesignStyleDeclaration = {}
  addSize(style, node, parent, css)
  addPositioning(style, node, parent)
  addSizeConstraints(style, node, css)
  addStroke(style, node, css)
  Object.assign(style, effectsToCSS(node.effects))
  if (node.opacity < 1) style.opacity = css('opacity', String(node.opacity))
  addCornerRadii(style, node, css)
  if (node.clipsContent) style.overflow = 'hidden'

  addLayoutChild(style, node, parent)
  if (node.layoutDirection === 'RTL') style.direction = 'rtl'

  if (node.layoutMode === 'GRID') {
    addGridContainer(style, node, css)
    addPadding(style, node, css)
  } else if (node.layoutMode !== 'NONE') {
    style.display = 'flex'
    // Row is the flexbox default.
    if (node.layoutMode === 'VERTICAL') style['flex-direction'] = 'column'
    const justifyContent = justifyContentToCSS(node.primaryAxisAlign)
    const alignItems = alignToCSS(node.counterAxisAlign)
    if (justifyContent) style['justify-content'] = justifyContent
    if (alignItems) style['align-items'] = alignItems
    if (node.layoutWrap === 'WRAP') style['flex-wrap'] = 'wrap'
    addFlexGap(style, node, css)
    addPadding(style, node, css)
  }

  return style
}

export function styleFromTextNode(
  node: SceneNode,
  parent: SceneNode | undefined,
  css: FieldCSS
): DesignStyleDeclaration {
  const style: DesignStyleDeclaration = {}
  addSize(style, node, parent, css)
  addPositioning(style, node, parent)
  addLayoutChild(style, node, parent)
  if (resolveNodeTextDirection(node) === 'RTL') style.direction = 'rtl'
  const color = fillToCSS(node.fills.at(0))
  style.color = color ? css('fills/0/color', color) : cssColor(BLACK)
  style['font-family'] = node.fontFamily
  style['font-size'] = css('fontSize', px(node.fontSize))
  style['font-weight'] = String(node.fontWeight)
  if (node.italic) style['font-style'] = 'italic'
  if (node.lineHeight !== null) style['line-height'] = css('lineHeight', px(node.lineHeight))
  if (node.letterSpacing !== 0)
    style['letter-spacing'] = css('letterSpacing', px(node.letterSpacing))
  if (node.textAlignHorizontal !== 'LEFT')
    style['text-align'] = node.textAlignHorizontal.toLowerCase()
  if (node.opacity < 1) style.opacity = css('opacity', String(node.opacity))
  const shadow = dropShadowToCSS(node.effects[0])
  if (shadow) style['text-shadow'] = shadow
  if (node.textDecoration !== 'NONE') {
    style['text-decoration-line'] =
      node.textDecoration === 'UNDERLINE' ? 'underline' : 'line-through'
  }
  const textTransform = textCaseToCSS(node.textCase)
  if (textTransform) style['text-transform'] = textTransform
  style['white-space'] = node.maxLines === 1 ? 'nowrap' : 'pre-wrap'
  return style
}
