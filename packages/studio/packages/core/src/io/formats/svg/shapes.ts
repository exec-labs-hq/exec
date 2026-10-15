import type { Fill, SceneNode } from '@exec-studio/scene-graph'

import { resolveFill, type SVGExportContext } from './defs'
import { svg, type SVGNode } from './node'
import {
  round,
  geometryBlobToSVGPath,
  vectorNetworkToSVGPaths,
  makePolygonPoints,
  hasRadius,
  roundedRectPath,
  arcPath
} from './paths'

function vectorShapeElements(
  node: SceneNode,
  common: Record<string, string | number | undefined>,
  strokeAttrs: Record<string, string | number | undefined>,
  ctx: SVGExportContext,
  fallbackFills?: Fill[]
): SVGNode[] {
  const elements: SVGNode[] = []
  if (node.fillGeometry.length > 0) {
    for (const geo of node.fillGeometry) {
      const d = geometryBlobToSVGPath(geo.commandsBlob)
      if (!d) continue
      const attrs = {
        d,
        'fill-rule': geo.windingRule === 'EVENODD' ? 'evenodd' : undefined,
        ...common
      }
      const pathFills = geo.fills?.length ? geo.fills : fallbackFills
      if (!pathFills) {
        elements.push(svg('path', attrs))
        continue
      }
      const visibleFills = pathFills.filter((fill) => fill.visible)
      if (visibleFills.length === 0) {
        elements.push(svg('path', { ...attrs, fill: 'none' }))
        continue
      }
      for (const [index, fill] of visibleFills.entries()) {
        const fillAttr = resolveFill(fill, node, ctx)
        if (!fillAttr) continue
        elements.push(
          svg('path', {
            ...attrs,
            fill: fillAttr,
            stroke: index === visibleFills.length - 1 ? common.stroke : 'none'
          })
        )
      }
    }
  } else if (node.vectorNetwork) {
    const paths = vectorNetworkToSVGPaths(node.vectorNetwork)
    for (const d of paths) {
      elements.push(svg('path', { d, ...common }))
    }
  }
  if (node.strokeGeometry.length > 0 && strokeAttrs.stroke && strokeAttrs.stroke !== 'none') {
    for (const geo of node.strokeGeometry) {
      const d = geometryBlobToSVGPath(geo.commandsBlob)
      if (d) {
        elements.push(
          svg('path', {
            d,
            fill: strokeAttrs.stroke as string,
            'fill-opacity': strokeAttrs['stroke-opacity'],
            stroke: 'none'
          })
        )
      }
    }
  }
  return elements.length > 0
    ? elements
    : [svg('rect', { width: round(node.width), height: round(node.height), ...common })]
}

function nodeShapeElements(
  node: SceneNode,
  fillAttr: string | null,
  strokeAttrs: Record<string, string | number | undefined>,
  ctx: SVGExportContext
): SVGNode[] {
  const common: Record<string, string | number | undefined> = {
    fill: fillAttr ?? 'none',
    ...strokeAttrs
  }

  switch (node.type) {
    case 'ELLIPSE': {
      if (node.arcData) {
        return [svg('path', { d: arcPath(node), ...common })]
      }
      return [
        svg('ellipse', {
          cx: round(node.width / 2),
          cy: round(node.height / 2),
          rx: round(node.width / 2),
          ry: round(node.height / 2),
          ...common
        })
      ]
    }

    case 'LINE':
      return [
        svg('line', {
          x1: 0,
          y1: 0,
          x2: round(node.width),
          y2: round(node.height),
          fill: 'none',
          ...strokeAttrs
        })
      ]

    case 'STAR':
    case 'POLYGON':
      return [svg('polygon', { points: makePolygonPoints(node), ...common })]

    case 'VECTOR':
      return vectorShapeElements(node, common, strokeAttrs, ctx)

    default: {
      if (hasRadius(node)) {
        if (node.independentCorners) {
          return [svg('path', { d: roundedRectPath(node), ...common })]
        }
        return [
          svg('rect', {
            width: round(node.width),
            height: round(node.height),
            rx: round(node.cornerRadius),
            ry: round(node.cornerRadius),
            ...common
          })
        ]
      }
      return [svg('rect', { width: round(node.width), height: round(node.height), ...common })]
    }
  }
}

export function hasPathLevelFills(node: SceneNode): boolean {
  return node.type === 'VECTOR' && node.fillGeometry.some((geometry) => geometry.fills?.length)
}

export function buildShapeChildren(
  node: SceneNode,
  visibleFills: Fill[],
  fillAttr: string | null,
  strokeAttrs: Record<string, string | number | undefined>,
  visibleStrokeCount: number,
  ctx: SVGExportContext
): SVGNode[] {
  if (hasPathLevelFills(node)) {
    return vectorShapeElements(
      node,
      { fill: fillAttr ?? 'none', ...strokeAttrs },
      strokeAttrs,
      ctx,
      visibleFills
    )
  }

  if (visibleFills.length > 1) {
    const elements: SVGNode[] = []
    for (const fill of visibleFills) {
      const ref = resolveFill(fill, node, ctx)
      if (ref) {
        elements.push(
          ...nodeShapeElements(
            node,
            ref,
            fill === visibleFills[visibleFills.length - 1] ? strokeAttrs : {},
            ctx
          )
        )
      }
    }
    return elements
  }

  const hasFillOrStroke = fillAttr || visibleStrokeCount > 0
  if (hasFillOrStroke && node.type !== 'GROUP') {
    return nodeShapeElements(node, fillAttr, strokeAttrs, ctx)
  }

  return []
}

