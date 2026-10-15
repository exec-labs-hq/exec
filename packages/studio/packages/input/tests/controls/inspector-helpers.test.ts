// UNRUN parity controls for the five approved A1 helper extractions (new exports: these are controls, not baseline REDs).
// Single-file command: npm --prefix packages/studio exec vitest -- run packages/input/tests/controls/inspector-helpers.test.ts
// Prerequisite: the extracted modules exist under packages/input/src/controls/** and `es-toolkit` resolves from the input package.
import { describe, expect, test, vi } from 'vitest'

import type { Editor } from '@exec-studio/core/editor'
import type { Effect, SceneNode } from '@exec-studio/scene-graph'

import { ALIGN_HORIZONTAL, ALIGN_VERTICAL } from '../../src/controls/layout/align-cells'
import { createGridTrackActions, trackLabel } from '../../src/controls/layout/grid-tracks'
import { isShadow, updateType } from '../../src/controls/effects/type-rule'
import {
  DEFAULT_STROKE,
  STROKE_CAP_VALUES,
  createStrokeGeometryActions,
  isStrokeCapValue
} from '../../src/controls/stroke/geometry'
import {
  borderWeight,
  createStrokeSideActions,
  currentAlign,
  currentSides,
  dashState,
  setDash,
  setGap,
  toggleDash,
  updateAlign
} from '../../src/controls/stroke/sides'

const node = (extra: Record<string, unknown>) => ({ id: 'n1', strokes: [], effects: [], ...extra }) as unknown as SceneNode
const fakeEditor = () => {
  const editor = {
    updateNodeWithUndo: vi.fn(),
    updateNode: vi.fn(),
    commitNodeUpdate: vi.fn(),
    undo: { runBatch: vi.fn((_label: string, run: () => void) => run()) }
  }
  return { editor, typed: editor as unknown as Editor }
}

describe('align tables', () => {
  test('both 3x3 tables keep their exact order', () => {
    expect(ALIGN_HORIZONTAL).toHaveLength(9)
    expect(ALIGN_VERTICAL).toHaveLength(9)
    expect(ALIGN_HORIZONTAL[1]).toEqual({ primary: 'CENTER', counter: 'MIN' })
    expect(ALIGN_VERTICAL[1]).toEqual({ primary: 'MIN', counter: 'CENTER' })
    expect(ALIGN_HORIZONTAL[8]).toEqual({ primary: 'MAX', counter: 'MAX' })
  })
})

describe('grid tracks', () => {
  test('labels', () => {
    expect(trackLabel({ sizing: 'FR', value: 2 })).toBe('2fr')
    expect(trackLabel({ sizing: 'FIXED', value: 40 })).toBe('40px')
    expect(trackLabel({ sizing: 'AUTO', value: 0 })).toBe('Auto')
  })
  test('update, add and remove call updateNodeWithUndo with the original labels', () => {
    const { editor, typed } = fakeEditor()
    const target = node({ gridTemplateColumns: [{ sizing: 'FR', value: 1 }, { sizing: 'AUTO', value: 0 }] })
    const actions = createGridTrackActions(typed, { value: target })
    actions.updateGridTrack('gridTemplateColumns', 1, { sizing: 'FIXED', value: 8 })
    expect(editor.updateNodeWithUndo).toHaveBeenLastCalledWith(
      'n1',
      { gridTemplateColumns: [{ sizing: 'FR', value: 1 }, { sizing: 'FIXED', value: 8 }] },
      'Change grid track'
    )
    actions.addTrack('gridTemplateColumns')
    expect(editor.updateNodeWithUndo).toHaveBeenLastCalledWith(
      'n1',
      { gridTemplateColumns: [{ sizing: 'FR', value: 1 }, { sizing: 'AUTO', value: 0 }, { sizing: 'FR', value: 1 }] },
      'Add grid track'
    )
    actions.removeTrack('gridTemplateColumns', 0)
    expect(editor.updateNodeWithUndo).toHaveBeenLastCalledWith(
      'n1',
      { gridTemplateColumns: [{ sizing: 'AUTO', value: 0 }] },
      'Remove grid track'
    )
  })
  test('a null node is a no-op', () => {
    const { editor, typed } = fakeEditor()
    createGridTrackActions(typed, { value: null }).addTrack('gridTemplateRows')
    expect(editor.updateNodeWithUndo).not.toHaveBeenCalled()
  })
})

describe('effect type rule (updateType, zero-statement extraction)', () => {
  const effect = (type: Effect['type']) => ({ type }) as Effect
  test('shadow to blur zeroes offset and spread and calls patch(index, changes)', () => {
    const patch = vi.fn()
    updateType(patch, node({ effects: [effect('DROP_SHADOW')] }), 0, 'LAYER_BLUR')
    expect(patch).toHaveBeenCalledWith(0, { type: 'LAYER_BLUR', offset: { x: 0, y: 0 }, spread: 0 })
  })
  test('blur to shadow restores the default offset', () => {
    const patch = vi.fn()
    updateType(patch, node({ effects: [effect('LAYER_BLUR')] }), 0, 'INNER_SHADOW')
    expect(patch).toHaveBeenCalledWith(0, { type: 'INNER_SHADOW', offset: { x: 0, y: 4 }, spread: 0 })
  })
  test('shadow to shadow only changes the type; a null node never patches', () => {
    const patch = vi.fn()
    updateType(patch, node({ effects: [effect('DROP_SHADOW')] }), 0, 'INNER_SHADOW')
    expect(patch).toHaveBeenCalledWith(0, { type: 'INNER_SHADOW' })
    updateType(patch, null, 0, 'LAYER_BLUR')
    expect(patch).toHaveBeenCalledTimes(1)
    expect(isShadow('DROP_SHADOW') && isShadow('INNER_SHADOW') && !isShadow('LAYER_BLUR')).toBe(true)
  })
})

describe('stroke geometry', () => {
  test('constants and cap guard', () => {
    expect(STROKE_CAP_VALUES).toEqual(['NONE', 'ROUND', 'SQUARE', 'ARROW_LINES', 'ARROW_EQUILATERAL'])
    expect(isStrokeCapValue('ROUND')).toBe(true)
    expect(isStrokeCapValue('BUTT')).toBe(false)
    expect(DEFAULT_STROKE).toMatchObject({ type: 'SOLID', weight: 1, align: 'CENTER', visible: true })
  })
  test('setCap clears per-vertex overrides and batches a multi selection', () => {
    const { editor, typed } = fakeEditor()
    const withVertex = node({
      id: 'a',
      strokes: [{ weight: 1 }],
      vectorNetwork: { vertices: [{ x: 0, y: 0, strokeCap: 'ARROW_LINES' }], segments: [], regions: [] }
    })
    const plain = node({ id: 'b', strokes: [{ weight: 1 }] })
    createStrokeGeometryActions(typed, { value: [withVertex, plain] }).setCap('ROUND')
    expect(editor.undo.runBatch).toHaveBeenCalledWith('Change stroke cap', expect.any(Function))
    const [, changes] = editor.updateNodeWithUndo.mock.calls.find((call) => call[0] === 'a') ?? []
    expect(changes.strokeCap).toBe('ROUND')
    expect(changes.vectorNetwork.vertices[0].strokeCap).toBeUndefined()
    expect(editor.updateNodeWithUndo.mock.calls.find((call) => call[0] === 'b')?.[1].vectorNetwork).toBeUndefined()
  })
  test('miter limit scrubs through updateNode and commits the ORIGINAL value once', () => {
    const { editor, typed } = fakeEditor()
    const target = node({ strokeMiterLimit: 4 })
    const actions = createStrokeGeometryActions(typed, { value: [target] })
    actions.updateMiterLimit(0)
    expect(editor.updateNode).toHaveBeenCalledWith('n1', { strokeMiterLimit: 1 })
    actions.updateMiterLimit(9)
    actions.commitMiterLimit(9)
    expect(editor.commitNodeUpdate).toHaveBeenCalledTimes(1)
    expect(editor.commitNodeUpdate).toHaveBeenCalledWith('n1', { strokeMiterLimit: 4 }, 'Change stroke miter limit')
  })
})

describe('stroke sides, dash and align', () => {
  test('currentSides and borderWeight', () => {
    expect(currentSides(null)).toBe('ALL')
    expect(currentSides(node({ independentStrokeWeights: true, borderTopWeight: 2, borderRightWeight: 2, borderBottomWeight: 2, borderLeftWeight: 2 }))).toBe('ALL')
    expect(currentSides(node({ independentStrokeWeights: true, borderTopWeight: 2, borderRightWeight: 0, borderBottomWeight: 0, borderLeftWeight: 0 }))).toBe('TOP')
    expect(currentSides(node({ independentStrokeWeights: true, borderTopWeight: 1, borderRightWeight: 2, borderBottomWeight: 0, borderLeftWeight: 0 }))).toBe('CUSTOM')
    expect(borderWeight(node({ borderLeftWeight: 3 }), 'left')).toBe(3)
    expect(borderWeight(null, 'top')).toBe(0)
  })
  test('dash state transitions', () => {
    expect(dashState(undefined)).toEqual({ dash: 6, gap: 6, on: false })
    expect(toggleDash(undefined)).toEqual({ dashPattern: [6, 6] })
    expect(toggleDash({ dashPattern: [3, 2] } as never)).toEqual({ dashPattern: [] })
    expect(setDash({ dashPattern: [3, 2] } as never, 0)).toEqual({ dashPattern: [1, 2] })
    expect(setGap({ dashPattern: [3, 2] } as never, 0)).toEqual({ dashPattern: [3, 1] })
  })
  test('align helpers', () => {
    const { editor, typed } = fakeEditor()
    const target = node({ strokes: [{ align: 'CENTER' }, { align: 'INSIDE' }] })
    expect(currentAlign(target)).toBe('CENTER')
    expect(currentAlign(null)).toBe('CENTER')
    updateAlign(typed, 'OUTSIDE', target)
    expect(editor.updateNodeWithUndo).toHaveBeenCalledWith('n1', { strokes: [{ align: 'OUTSIDE' }, { align: 'OUTSIDE' }] }, 'Change stroke align')
  })
  test('selectSide writes the original labels and closes the menu handle', () => {
    const { editor, typed } = fakeEditor()
    const menu = { value: true }
    const target = node({ strokes: [{ weight: 3 }] })
    const actions = createStrokeSideActions(typed, menu)
    actions.selectSide('TOP', target)
    expect(editor.updateNodeWithUndo).toHaveBeenLastCalledWith(
      'n1',
      { independentStrokeWeights: true, borderTopWeight: 3, borderRightWeight: 0, borderBottomWeight: 0, borderLeftWeight: 0 },
      'Stroke top only'
    )
    expect(menu.value).toBe(false)
    actions.selectSide('ALL', target)
    expect(editor.updateNodeWithUndo).toHaveBeenLastCalledWith('n1', expect.objectContaining({ independentStrokeWeights: false }), 'Stroke all sides')
    actions.updateBorderWeight('right', 5, target)
    expect(editor.updateNodeWithUndo).toHaveBeenLastCalledWith('n1', { borderRightWeight: 5 }, 'Change stroke weight')
    actions.selectSide('LEFT', null)
    expect(editor.updateNodeWithUndo).toHaveBeenCalledTimes(3)
  })
})
