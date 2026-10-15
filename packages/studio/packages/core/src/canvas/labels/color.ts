import { WHITE, type Color } from '@exec-studio/scene-graph'
import { compositeOver, readableForeground } from '@exec-studio/scene-graph/color'

export function canvasLabelForeground(background: Color, canvasBackground: Color = WHITE): Color {
  return readableForeground(compositeOver(background, canvasBackground))
}
