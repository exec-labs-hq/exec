import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright'
import { allocateQaArtifacts } from './qa-artifacts.mjs'

const evidenceBase = fileURLToPath(new URL('../../../../../planning/visual-qa/exec-canvas-input/', import.meta.url))
const evidence = await allocateQaArtifacts(process.argv.slice(2), evidenceBase)
console.error('Canvas QA artifacts:', evidence)
const server = await createServer({configFile: fileURLToPath(new URL('./vite.config.ts', import.meta.url)), logLevel: 'error'})
let browser
try {
  await server.listen()
  browser = await chromium.launch({headless: true, channel: 'chromium', args: ['--enable-gpu', '--use-angle=metal']})
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}, deviceScaleFactor: 1})
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('http://127.0.0.1:5187', {waitUntil: 'networkidle'})
  await page.waitForFunction(() => window.__execCanvasHarness?.editor.renderer?.fontsLoaded, {timeout: 30_000})
  await page.screenshot({path: join(evidence, 'fixture-2000.png')})
  const gpu = await page.evaluate(() => {
    const gl = document.querySelector('canvas').getContext('webgl2')
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unavailable'
  })
  const read = () => page.evaluate(() => {
    const editor = window.__execCanvasHarness.editor
    const first = editor.graph.getChildren(editor.state.currentPageId).find(node => node.name === 'Fixture 1')
    return {id: first.id, x: first.x, y: first.y, width: first.width, height: first.height, rotation: first.rotation,
      selected: [...editor.state.selectedIds], panX: editor.state.panX, panY: editor.state.panY, zoom: editor.state.zoom}
  })
  const setView = async (x = 30, y = 30) => page.evaluate(({x,y}) => {
    const editor = window.__execCanvasHarness.editor
    editor.zoomTo100()
    editor.pan(x - editor.state.panX, y - editor.state.panY)
  }, {x,y})
  const point = async (x,y) => page.evaluate(({x,y}) => {
    const {editor} = window.__execCanvasHarness
    const rect = document.querySelector('canvas').getBoundingClientRect()
    return {x: rect.left + editor.state.panX + x * editor.state.zoom, y: rect.top + editor.state.panY + y * editor.state.zoom}
  }, {x,y})
  const drag = async (from,to) => {
    await page.mouse.move(from.x,from.y)
    await page.mouse.down()
    await page.mouse.move(to.x,to.y,{steps: 6})
    await page.mouse.up()
  }
  await setView()
  const before = await read()
  const center = await point(before.x + before.width/2, before.y + before.height/2)
  await page.mouse.click(center.x,center.y)
  assert.deepEqual((await read()).selected,[before.id])
  await drag(center,{x: center.x + 21,y: center.y + 31})
  const moved = await read()
  assert.notEqual(moved.x,before.x)
  assert.notEqual(moved.y,before.y)
  const corner = await point(moved.x+moved.width,moved.y+moved.height)
  await drag(corner,{x: corner.x+20,y: corner.y+25})
  const resized = await read()
  assert.notEqual(resized.width,moved.width)
  const rotate = await point(resized.x+resized.width+9,resized.y+resized.height+9)
  await drag(rotate,{x: rotate.x-35,y: rotate.y+30})
  assert.notEqual((await read()).rotation,resized.rotation)
  await page.screenshot({path: join(evidence,'select-move-resize-rotate.png')})

  // Draw outside the fixture so frames never adopt existing fixture nodes.
  await setView(-4900,-4900)
  const drawn = []
  for (const [tool,start,end] of [['RECTANGLE',[100,100],[220,170]],['FRAME',[300,100],[450,230]],['TEXT',[550,100],[700,150]]]) {
    await page.locator(`[data-tool="${tool}"]`).click()
    const rect = await page.locator('canvas').boundingBox()
    await drag({x: rect.x+start[0],y: rect.y+start[1]},{x: rect.x+end[0],y: rect.y+end[1]})
    const id = await page.evaluate(() => [...window.__execCanvasHarness.editor.state.selectedIds][0])
    drawn.push(id)
    if (tool === 'TEXT') {
      await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA')
      await page.keyboard.type('Canvas input QA')
      await page.keyboard.press('Escape')
      assert.equal(await page.evaluate(id => window.__execCanvasHarness.editor.graph.getNode(id).text,id),'Canvas input QA')
    }
    assert.equal(await page.evaluate(id => window.__execCanvasHarness.editor.graph.getNode(id).type,id),tool)
  }
  await page.screenshot({path: join(evidence,'draw-frame-rectangle-text.png')})
  await page.locator('[data-tool="HAND"]').click()
  const priorPan = await read()
  await drag({x: 850,y: 650},{x: 900,y: 680})
  assert.notEqual((await read()).panX,priorPan.panX)
  const priorZoom = (await read()).zoom
  await page.mouse.move(700,600)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0,-10)
  await page.keyboard.up('Control')
  await page.waitForFunction(previous => window.__execCanvasHarness.editor.state.zoom !== previous,priorZoom)
  await page.evaluate(ids => {
    const {editor} = window.__execCanvasHarness
    for (const id of ids) editor.graph.deleteNode(id)
    editor.clearSelection()
    editor.setTool('SELECT')
    editor.zoomToFit()
  },drawn)
  const nodeCount = await page.evaluate(() => [...window.__execCanvasHarness.editor.graph.getAllNodes()]
    .filter(node => node.name.startsWith('Fixture ')).length)
  assert.equal(nodeCount,2000)
  const benchmark = await page.evaluate(() => window.__execCanvasHarness.benchmark())
  await page.screenshot({path: join(evidence,'benchmark-2000.png')})
  assert.deepEqual(errors,[])
  const report = {browser: await browser.version(), gpu, viewport: {width:1440,height:1000,dpr:1},
    platform: process.platform, arch: process.arch, nodeCount,
    interactions: ['select','move','resize','rotate','frame','rectangle','text','pan','zoom'], benchmark}
  await writeFile(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n', {flag: 'wx'})
  console.log(JSON.stringify(report,null,2))
} finally {
  await browser?.close()
  await server.close()
}
