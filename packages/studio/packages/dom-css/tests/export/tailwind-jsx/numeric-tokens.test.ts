import { describe, expect, test } from 'bun:test'

import { compileTailwindCSS, sceneNodesToTailwindJSX } from '#dom-css/index'
import { serializeTailwindClasses } from '#dom-css/export/html'
import { tokenStylesheet } from '#dom-css/tokens/index'

import { makeGraph, pageId } from './helpers'

function numericTheme() {
  const graph = makeGraph()
  graph.addCollection({
    id: 'theme',
    name: 'Theme',
    modes: [{ modeId: 'base', name: 'Base' }, { modeId: 'large', name: 'Large' }],
    defaultModeId: 'base',
    variableIds: []
  })
  for (const [id, name, scope, base, large] of [
    ['size', 'Text/7', 'FONT_SIZE', 42, 54],
    ['radius', 'Radius/3', 'CORNER_RADIUS', 20, 30],
    ['tracking', 'Tracking/1', 'LETTER_SPACING', 2, -3]
  ] as const) {
    graph.addVariable({
      id,
      name,
      type: 'FLOAT',
      collectionId: 'theme',
      valuesByMode: { base, large },
      scopes: [scope],
      description: '',
      hiddenFromPublishing: false
    })
  }
  return graph
}

function classesOf(code: string): string[] {
  return [...code.matchAll(/className="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/))
}

describe('numeric design-token export', () => {
  test('preserves importance while expanding compound variable declarations', () => {
    const className = serializeTailwindClasses({
      type: 'element',
      tagName: 'div',
      attrs: {},
      children: [],
      inlineStyle: { padding: 'var(--spacing-gutter) 12px !important' }
    }, ['--spacing-gutter'])

    expect(className?.split(' ')).toEqual(expect.arrayContaining([
      '!pt-gutter', '!pr-3', '!pb-gutter', '!pl-3'
    ]))
  })

  test.each([
    ['var(--radius-3) 12px', ['rounded-tl-3', 'rounded-br-3', 'rounded-tr-[12px]', 'rounded-bl-[12px]']],
    ['var(--radius-3) var(--radius-3) var(--radius-3) var(--radius-3)', ['rounded-3']],
    ['VAR(--radius-3) 12px', ['rounded-tl-3', 'rounded-br-3', 'rounded-tr-[12px]', 'rounded-bl-[12px]']],
    ['VAR(--radius-3)', ['rounded-3']]
  ] satisfies [string, string[]][])('preserves token origins in the compound radius %s', (radius, expected) => {
    const className = serializeTailwindClasses({
      type: 'element',
      tagName: 'div',
      attrs: {},
      children: [],
      inlineStyle: { 'border-radius': radius }
    }, ['--radius-3'])

    expect(className?.split(' ')).toEqual(expect.arrayContaining(expected))
    expect(className).not.toContain('rounded-[12px]')
  })

  test.each(['base', 'large'] as const)('preserves token values and the %s mode binding', async (mode) => {
    const graph = numericTheme()
    graph.setActiveMode('theme', mode)
    const text = graph.createNode('TEXT', pageId(graph), {
      width: 200,
      height: 60,
      text: 'Token typography',
      fontSize: mode === 'base' ? 42 : 54,
      letterSpacing: mode === 'base' ? 2 : -3,
      boundVariables: { fontSize: 'size', letterSpacing: 'tracking' }
    })
    const box = graph.createNode('RECTANGLE', pageId(graph), {
      width: 100,
      height: 60,
      cornerRadius: mode === 'base' ? 20 : 30,
      boundVariables: { cornerRadius: 'radius' }
    })

    const code = sceneNodesToTailwindJSX(graph, [text.id, box.id])
    const classes = classesOf(code)
    expect(classes).toContain('text-7')
    expect(classes).toContain('tracking-1')
    expect(classes).toContain('rounded-3')
    if (mode === 'large') expect(code).toContain('data-theme="large"')
    const stylesheet = await tokenStylesheet(graph, { format: 'tailwind' })
    const css = await compileTailwindCSS(classes, { css: stylesheet.css })
    expect(css).toContain('font-size: var(--text-7)')
    expect(css).toContain('border-radius: var(--radius-3)')
    expect(css).toContain('letter-spacing: var(--tracking-1)')
    expect(css).toContain('--text-7: 42px')
    expect(css).toContain('--text-7: 54px')
    expect(css).toContain('--radius-3: 20px')
    expect(css).toContain('--radius-3: 30px')
    expect(css).toContain('--tracking-1: 2px')
    expect(css).toContain('--tracking-1: -3px')
  })

  test('keeps literal values when a numeric token with the same utility exists', () => {
    const graph = numericTheme()
    const bound = graph.createNode('TEXT', pageId(graph), {
      width: 200,
      height: 60,
      text: 'Bound typography',
      fontSize: 42,
      boundVariables: { fontSize: 'size' }
    })
    const text = graph.createNode('TEXT', pageId(graph), {
      width: 200,
      height: 40,
      text: 'Literal typography',
      fontSize: 28,
      letterSpacing: -4
    })
    const box = graph.createNode('RECTANGLE', pageId(graph), {
      width: 100,
      height: 40,
      cornerRadius: 12
    })

    const classes = classesOf(sceneNodesToTailwindJSX(graph, [bound.id, text.id, box.id]))
    expect(classes).toContain('text-7')
    expect(classes).toContain('text-[28px]')
    expect(classes).toContain('tracking-[-4px]')
    expect(classes).toContain('rounded-[12px]')
  })

  test.each([
    [['topLeftRadius'], 'rounded-tl-3'],
    [['topRightRadius'], 'rounded-tr-3'],
    [['bottomRightRadius'], 'rounded-br-3'],
    [['bottomLeftRadius'], 'rounded-bl-3']
  ] as const)('preserves corner bindings for %j as %s', (fields, utility) => {
    const graph = numericTheme()
    const box = graph.createNode('RECTANGLE', pageId(graph), {
      width: 100,
      height: 40,
      independentCorners: true,
      ...Object.fromEntries(fields.map((field) => [field, 20])),
      boundVariables: Object.fromEntries(fields.map((field) => [field, 'radius']))
    })

    expect(classesOf(sceneNodesToTailwindJSX(graph, [box.id]))).toContain(utility)
  })

  test('preserves independent radius bindings beside a colliding literal radius', () => {
    const graph = numericTheme()
    const box = graph.createNode('RECTANGLE', pageId(graph), {
      width: 100,
      height: 40,
      independentCorners: true,
      topLeftRadius: 20,
      topRightRadius: 12,
      bottomRightRadius: 0,
      bottomLeftRadius: 0,
      boundVariables: { topLeftRadius: 'radius' }
    })

    const classes = classesOf(sceneNodesToTailwindJSX(graph, [box.id]))
    expect(classes).toContain('rounded-tl-3')
    expect(classes).toContain('rounded-tr-[12px]')
  })
})
