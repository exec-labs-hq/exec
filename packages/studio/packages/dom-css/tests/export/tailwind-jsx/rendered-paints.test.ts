import { expect, test } from 'bun:test'
import { transform } from 'esbuild'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { chromium } from 'playwright'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { compileTailwindCSS, sceneNodesToTailwindJSX } from '#dom-css/index'
import { SceneGraph, type Fill } from '@exec-studio/scene-graph'

const RED_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg=='
const BLUE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWNgYPj/HwADAgH/FAeIXAAAAABJRU5ErkJggg=='
const solid = (value: number): Fill => ({
  type: 'SOLID', color: { r: value, g: value, b: value, a: 1 }, opacity: 1, visible: true
})
const image = (hash: string, opacity = 1): Fill => ({
  type: 'IMAGE', imageHash: hash, imageScaleMode: 'FILL',
  color: { r: 1, g: 1, b: 1, a: 1 }, opacity, visible: true
})

function classesOf(markup: string): string[] {
  const classes: string[] = []
  function collect(node: DefaultTreeAdapterMap['node']): void {
    if ('attrs' in node) {
      for (const attr of node.attrs) if (attr.name === 'class') classes.push(...attr.value.split(/\s+/))
    }
    if ('childNodes' in node) for (const child of node.childNodes) collect(child)
  }
  collect(parseFragment(markup))
  return classes
}

/** Exercise the generated JSX and real Tailwind CSS as a consuming React application does. */
test('rendered image stacks preserve opacity, overlays and nested text Fill width', async () => {
  const graph = new SceneGraph()
  const pageId = graph.getPages()[0].id
  graph.images.set('red', Buffer.from(RED_PNG, 'base64'))
  graph.images.set('blue', Buffer.from(BLUE_PNG, 'base64'))
  const hero = graph.createNode('FRAME', pageId, {
    name: 'Hero', width: 100, height: 60, layoutMode: 'VERTICAL', counterAxisAlign: 'MIN',
    fills: [solid(0), image('red', 0.5)]
  })
  // This content stays in normal flow, which catches positive/auto paint z-index mistakes.
  graph.createNode('TEXT', hero.id, {
    name: 'Overlay', width: 100, height: 25, fontSize: 20, text: 'OVERLAY', fills: [solid(1)]
  })
  const multi = graph.createNode('FRAME', pageId, {
    name: 'Multiple', width: 100, height: 60, fills: [image('red'), image('blue', 0.5)]
  })
  const outer = graph.createNode('FRAME', pageId, {
    name: 'Outer', width: 400, height: 120, layoutMode: 'VERTICAL', counterAxisAlign: 'MIN'
  })
  const inner = graph.createNode('FRAME', outer.id, {
    name: 'Inner', width: 300, height: 100, layoutMode: 'VERTICAL', counterAxisAlign: 'MIN'
  })
  graph.createNode('TEXT', inner.id, {
    name: 'Stretch', width: 300, height: 40, text: 'The paragraph fills its available parent width.',
    textAutoResize: 'HEIGHT', layoutAlignSelf: 'STRETCH'
  })
  const jsx = sceneNodesToTailwindJSX(graph, [hero.id, multi.id, outer.id])
  const { code } = await transform(`<>${jsx}</>`, {
    loader: 'jsx', jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment'
  })
  const markup = renderToStaticMarkup(new Function('React', `return ${code}`)(React))
  const css = await compileTailwindCSS(classesOf(markup))
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 600, height: 400 }, deviceScaleFactor: 1 })
    await page.setContent(`<style>${css}</style>${markup}`)
    await page.evaluate(() => document.fonts.ready)
    const screenshot = await page.locator('[data-name="Hero"]').screenshot()
    const stackScreenshot = await page.locator('[data-name="Multiple"]').screenshot()
    if (process.env.EXEC_CANVAS_EXPORT_SCREENSHOT) {
      await page.screenshot({ path: process.env.EXEC_CANVAS_EXPORT_SCREENSHOT })
    }
    const pixels = await page.evaluate(async ({ heroPNG, stackPNG }) => {
      async function decode(png: string): Promise<ImageData> {
        const image = new Image()
        image.src = `data:image/png;base64,${png}`
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0)
        return context.getImageData(0, 0, image.width, image.height)
      }
      const hero = await decode(heroPNG)
      const stack = await decode(stackPNG)
      const sample = (data: ImageData) => [...data.data.slice((40 * data.width + 50) * 4, (40 * data.width + 50) * 4 + 4)]
      let whitePixels = 0
      for (let y = 0; y < 25; y++) for (let x = 0; x < hero.width; x++) {
        const index = (y * hero.width + x) * 4
        if (hero.data[index] > 230 && hero.data[index + 1] > 230 && hero.data[index + 2] > 230) whitePixels++
      }
      return { background: sample(hero), stacked: sample(stack), whitePixels }
    }, { heroPNG: screenshot.toString('base64'), stackPNG: stackScreenshot.toString('base64') })
    expect(pixels.background).toEqual([128, 0, 0, 255])
    expect(pixels.stacked).toEqual([127, 0, 128, 255])
    expect(pixels.whitePixels).toBeGreaterThan(20)
    const dimensions = await page.locator('[data-name="Stretch"]').evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      parentWidth: element.parentElement!.getBoundingClientRect().width,
      alignSelf: getComputedStyle(element).alignSelf
    }))
    expect(dimensions).toEqual({ width: 300, parentWidth: 300, alignSelf: 'stretch' })
  } finally {
    await browser.close()
  }
}, 90_000) // The first Chromium launch on a hosted runner can take over 30 seconds.
