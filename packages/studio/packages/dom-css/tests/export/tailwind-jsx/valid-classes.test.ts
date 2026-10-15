import { describe, expect, test } from 'bun:test'

import { compileTailwindCSS } from '#dom-css/index'

import { makeGraph, pageId, tw } from './helpers'

/** A class as it appears in a selector: every character outside [A-Za-z0-9_-] is escaped. */
const selector = (name: string) => `.${name.replace(/[^\w-]/g, '\\$&')}`

/** The classes of every `className` in exported JSX. */
const classesOf = (jsx: string) =>
  [...jsx.matchAll(/className="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/))

async function expectEveryClassToCompile(jsx: string) {
  const classes = classesOf(jsx)
  expect(classes.length).toBeGreaterThan(0)
  const css = await compileTailwindCSS(classes)
  for (const name of classes) expect(css, `${name} produced no CSS`).toContain(selector(name))
}

describe('Tailwind JSX classes exist in Tailwind v4', () => {
  test.each([1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 28, 32, 40, 48, 64, 100])(
    'corner radius %ipx',
    async (radius) => {
      const graph = makeGraph()
      const node = graph.createNode('RECTANGLE', pageId(graph), {
        width: 100,
        height: 100,
        cornerRadius: radius
      })
      await expectEveryClassToCompile(tw(graph, node.id))
    }
  )

  test('independent corner radii', async () => {
    const graph = makeGraph()
    const node = graph.createNode('RECTANGLE', pageId(graph), {
      width: 100,
      height: 100,
      independentCorners: true,
      topLeftRadius: 12,
      topRightRadius: 16,
      bottomRightRadius: 1,
      bottomLeftRadius: 4
    })
    await expectEveryClassToCompile(tw(graph, node.id))
  })

  test.each([1, 4, 8, 12, 14, 16, 28, 32, 40, 64, 100])('font size %ipx', async (fontSize) => {
    const graph = makeGraph()
    const node = graph.createNode('TEXT', pageId(graph), {
      width: 200,
      height: 24,
      text: 'Hello',
      fontSize
    })
    await expectEveryClassToCompile(tw(graph, node.id))
  })

  test.each([-4, -0.5, 1, 4, 8, 12, 16])('letter spacing %ipx', async (letterSpacing) => {
    const graph = makeGraph()
    const node = graph.createNode('TEXT', pageId(graph), {
      width: 200,
      height: 24,
      text: 'Hello',
      letterSpacing
    })
    await expectEveryClassToCompile(tw(graph, node.id))
  })
})
