import type { Editor } from '@exec-studio/core/editor'
import { cloneVectorNetwork, type SceneNode } from '@exec-studio/scene-graph'
import { copyDerivedGlyphs, copyGeometryPaths, copyStrokes } from '@exec-studio/scene-graph/copy'
import { optionalEditorState } from '../snap'
import type { DragResize } from '../types'

/**
 * Deep-copy geometry read back from a previewed node — preview values can
 * be reactivity-wrapped, and storing proxies breaks structuredClone snapshots
 * (delete/undo would throw DataCloneError).
 */
function snapshotResizeFinal(node: SceneNode): Partial<SceneNode> {
  const final: Partial<SceneNode> = {
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height
  }
  if (node.vectorNetwork) final.vectorNetwork = cloneVectorNetwork(node.vectorNetwork)
  if (node.fillGeometry.length > 0) final.fillGeometry = copyGeometryPaths(node.fillGeometry)
  // Path-text reflow legitimately EMPTIES strokeGeometry (textPathBox marks
  // those nodes) — commit it so the pre-resize silhouettes don't resurrect.
  // Everything else keeps the length guard: a spurious strokeGeometry key on
  // plain nodes would clear their raw Figma payload on commit.
  if (node.strokeGeometry.length > 0 || node.textPathBox) {
    final.strokeGeometry = copyGeometryPaths(node.strokeGeometry)
  }
  if (node.derivedTextGlyphs?.length) {
    final.derivedTextGlyphs = copyDerivedGlyphs(node.derivedTextGlyphs)
  }
  if (node.textPathBox) final.textPathBox = { ...node.textPathBox }
  if (node.textPathData) final.textPathData = structuredClone(node.textPathData)
  if (node.strokes.length > 0) final.strokes = copyStrokes(node.strokes)
  return final
}

/**
 * Resize commits run inside preserveSourceMetadataDuring so the raw Figma
 * payload (vectorData, textPathStart, effects, ...) survives — but the
 * geometry-derived raw fields are now stale and export PREFERS them over
 * node values (rawSize would resurrect the pre-resize dimensions in the
 * exported file). Invalidate exactly those.
 */
function clearResizedRawGeometry(editor: Editor, nodeId: string): void {
  const node = editor.graph.getNode(nodeId)
  if (!node) return
  node.source.fig.rawSize = null
  node.source.fig.rawTransform = null
  const raw = node.source.fig.rawNodeFields
  delete raw.fillGeometry
  delete raw.strokeGeometry
  delete raw.strokeWeight
  // vectorData is dual-use: for VECTOR nodes it gates nodeForGeometryExport —
  // leaving it makes export pair stale raw vectorData with styleID-less
  // explicit paths (multi-color icons turn gray). For TEXT it is the
  // TEXT_PATH layout path and must survive or reflow dies.
  if (node.type !== 'TEXT') delete raw.vectorData
}

export function commitResizePreview(dragState: DragResize, editor: Editor) {
  // See applyResize — reactive drag state must not leak into graph writes.
  const d = dragState
  const isSection = editor.graph.getNode(d.nodeId)?.type === 'SECTION'
  // One undo step: the resize, the layers a section now covers, and the groups around the layer
  // fitting it again, as a move does, so a group's selection box never lags behind what it holds.
  editor.undo.runBatch('Resize', () => {
    commitResizeGeometry(d, editor)
    if (isSection) editor.adoptCoveredLayers(d.nodeId)
    const parentId = editor.graph.getNode(d.nodeId)?.parentId
    if (parentId) editor.fitEnclosingGroups([parentId])
  })
}

function commitResizeGeometry(d: DragResize, editor: Editor) {
  optionalEditorState(editor)?.snapGuides.splice(0)
  const node = editor.graph.getNode(d.nodeId)
  if (!node) return
  const finalChanges = snapshotResizeFinal(node)

  if (d.origChildren) {
    const finalChildren = new Map<string, Partial<SceneNode>>()
    for (const [childId] of d.origChildren) {
      const child = editor.graph.getNode(childId)
      if (!child) continue
      finalChildren.set(childId, snapshotResizeFinal(child))
    }
    editor.graph.updateNodePreview(d.nodeId, d.origRect)
    for (const [childId, orig] of d.origChildren) {
      editor.graph.updateNodePreview(childId, {
        x: orig.x,
        y: orig.y,
        width: orig.width,
        height: orig.height,
        vectorNetwork: orig.vectorNetwork,
        fillGeometry: orig.fillGeometry,
        strokeGeometry: orig.strokeGeometry,
        derivedTextGlyphs: orig.derivedTextGlyphs,
        strokes: orig.strokes,
        textPathData: orig.textPathData,
        textPathBox: orig.textPathBox
      })
    }
    // Resize is geometric — the raw Figma import payload (vectorData,
    // textPathStart, effects, ...) must survive or path-text reflow works
    // exactly once and export fidelity degrades.
    editor.graph.preserveSourceMetadataDuring(() => {
      editor.updateNode(d.nodeId, finalChanges)
      for (const [childId, final] of finalChildren) {
        editor.updateNode(childId, final)
      }
    })
    clearResizedRawGeometry(editor, d.nodeId)
    for (const [childId] of finalChildren) clearResizedRawGeometry(editor, childId)
    editor.commitGroupResize(d.nodeId, d.origRect, d.origChildren)
    editor.requestRepaint()
  } else {
    editor.graph.updateNodePreview(d.nodeId, d.origRect)
    // See the group branch — raw import payload survives geometric commits.
    editor.graph.preserveSourceMetadataDuring(() => {
      editor.updateNode(d.nodeId, finalChanges)
    })
    clearResizedRawGeometry(editor, d.nodeId)
    const original: Parameters<typeof editor.commitResize>[1] = { ...d.origRect }
    if (d.origVectorNetwork || node.vectorNetwork) original.vectorNetwork = d.origVectorNetwork
    if (d.origFillGeometry.length > 0) original.fillGeometry = d.origFillGeometry
    if (d.origStrokeGeometry.length > 0) original.strokeGeometry = d.origStrokeGeometry
    if (d.origDerivedTextGlyphs?.length) original.derivedTextGlyphs = d.origDerivedTextGlyphs
    if (d.origStrokes.length > 0) original.strokes = d.origStrokes
    if (d.origTextPathData) original.textPathData = d.origTextPathData
    if (d.origTextPathBox) original.textPathBox = d.origTextPathBox
    editor.commitResize(d.nodeId, original)
  }
}
