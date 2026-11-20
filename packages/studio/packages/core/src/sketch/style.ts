import type { Fill, SceneNode, StrokeCap } from '@exec-studio/scene-graph'
import { colorToFill } from '@exec-studio/scene-graph/color'

export interface SketchStyle {
  stroke?: string | null
  fill?: string | null
  strokeWidth?: number
  strokePattern?: 'solid' | 'dash' | 'dot'
  fillPattern?: 'solid' | 'hatch' | 'crosshatch'
  roughness?: number
  arrowCap?: Extract<StrokeCap, 'ARROW_LINES' | 'ARROW_EQUILATERAL'>
}

export const DEFAULT_SKETCH_STYLE = { stroke: '#64748b', fill: null, strokeWidth: 2 }

export function drawingDashes(pattern: SketchStyle['strokePattern'], width: number): number[] | undefined {
  if (pattern === 'dash') return [width * 3, width * 2]
  if (pattern === 'dot') return [width / 4, width * 2]
  if (pattern === 'solid') return []
}

function patternedFill(fill: Fill, cross: boolean): Fill {
  const transparent = { ...fill.color, a: 0 }
  const bands = 12
  const gradientStops = [{ position: 0, color: transparent }]
  for (let index = 0; index < bands; index++) {
    const start = (index + 0.25) / bands
    const end = (index + 0.5) / bands
    gradientStops.push(
      { position: start, color: transparent }, { position: start, color: fill.color },
      { position: end, color: fill.color }, { position: end, color: transparent }
    )
  }
  gradientStops.push({ position: 1, color: transparent })
  return {
    ...fill, type: 'GRADIENT_LINEAR', gradientStops,
    gradientTransform: { m00: 1, m01: cross ? 1 : -1, m02: 0, m10: cross ? -1 : 1, m11: 1, m12: cross ? 1 : 0 }
  }
}

function drawingFills(color: string, pattern: SketchStyle['fillPattern']): Fill[] {
  const fill = colorToFill(color)
  if (pattern === 'hatch') return [patternedFill(fill, false)]
  if (pattern === 'crosshatch') return [patternedFill(fill, false), patternedFill(fill, true)]
  return [fill]
}

export function sketchStylePatch(
  node: Pick<SceneNode, 'type' | 'strokes' | 'strokeWeight' | 'strokeCap'>,
  style: SketchStyle
): Partial<SceneNode> {
  if (node.type === 'GROUP') return {}
  const { fill, stroke, strokeWidth, strokePattern, fillPattern, arrowCap } = style
  if (node.type === 'TEXT') {
    const color = stroke !== undefined ? stroke : fill
    return color === undefined ? {} : { fills: color ? [colorToFill(color)] : [] }
  }
  const prior = node.strokes[0]
  const weight = strokeWidth ?? prior?.weight ?? (node.strokeWeight || 2)
  const dashPattern = drawingDashes(strokePattern, weight)
  const paint = stroke === undefined ? prior : stroke ? colorToFill(stroke) : null
  const canFill = node.type !== 'LINE' && node.type !== 'VECTOR'
  const cap = arrowCap ?? (node.strokeCap === 'ARROW_LINES' || node.strokeCap === 'ARROW_EQUILATERAL' ? node.strokeCap : prior?.cap ?? 'ROUND')
  return {
    ...(canFill && fill !== undefined ? { fills: fill ? drawingFills(fill, fillPattern) : [] } : {}),
    ...(stroke !== undefined || strokeWidth !== undefined || dashPattern !== undefined || arrowCap !== undefined
      ? {
          strokeWeight: weight,
          ...(arrowCap && node.type === 'LINE' ? { strokeCap: arrowCap } : {}),
          strokes: paint ? [{
            ...prior,
            ...paint,
            align: prior?.align ?? 'CENTER',
            weight,
            cap,
            join: prior?.join ?? 'ROUND',
            ...(dashPattern ? { dashPattern } : {}),
          }, ...node.strokes.slice(1)] : node.strokes.slice(1)
        }
      : {})
  }
}
