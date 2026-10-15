import { expect, test } from 'bun:test'

import { createEditor } from '@exec-studio/core/editor'
import { exportFigFile, parseFigFile, populateFigPage } from '@exec-studio/core/io/formats/fig'
import { initCodec } from '@exec-studio/core/kiwi'
import { SceneGraph } from '@exec-studio/scene-graph'

test('new pages in reader-backed graphs are live and never queried from the archive', async () => {
  await initCodec()
  const source = new SceneGraph()
  source.createNode('RECTANGLE', source.getPages()[0].id)
  const graph = await parseFigFile((await exportFigFile(source)).slice().buffer as ArrayBuffer, {
    populate: 'none'
  })
  const page = graph.addPage('New page')
  expect(populateFigPage(graph, page.id)).toBe(false)
  const editor = createEditor({ graph })
  await expect(editor.switchPage(page.id)).resolves.toBeUndefined()
  expect(editor.state.currentPageId).toBe(page.id)
})
