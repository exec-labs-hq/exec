import { twirl } from 'twirlwind'

import { parseCSSName } from '../tokens/names'
import type { DesignDocument, DesignElement, DesignNode, DesignText } from '../types'
import { toTailwindV4 } from './tailwind-v4'

export interface SerializeHTMLOptions {
  style?: 'inline' | 'tailwind'
  /** Custom properties declared in `@theme`; a `var()` naming one becomes its utility. */
  themeVariables?: readonly string[]
}

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

export function splitWhitespace(value: string): string[] {
  const parts: string[] = []
  let current = ''
  for (const char of value) {
    if (char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f') {
      if (current.length > 0) parts.push(current)
      current = ''
    } else {
      current += char
    }
  }
  if (current.length > 0) parts.push(current)
  return parts
}

function escapeText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function escapeAttr(value: string): string {
  return escapeText(value).replaceAll('"', '&quot;')
}

function serializeText(node: DesignText): string {
  return escapeText(node.text)
}

function serializeStyle(node: DesignElement): string | undefined {
  if (!node.inlineStyle || Object.keys(node.inlineStyle).length === 0) return undefined
  return Object.entries(node.inlineStyle)
    .filter(([, value]) => value !== '')
    .map(([property, value]) => `${property}: ${value}`)
    .join('; ')
}

export function serializeTailwindClasses(
  node: DesignElement,
  themeVariables: readonly string[] = []
): string | undefined {
  const literals: Record<string, string> = {}
  const references: Record<string, string> = {}
  const options = { theme: { variables: themeVariables } }
  for (const [property, value] of Object.entries(node.inlineStyle ?? {})) {
    if (!value) continue
    const lowerValue = value.toLowerCase()
    // Let the converter expand compound references without merging token and literal corners.
    const expanded =
      lowerValue.includes('var(') && !parseCSSName(lowerValue)
        ? twirl.convert({ [property]: value }, { ...options, compression: 'none' })
        : undefined
    const declarations = expanded
      ? [...expanded.exact, ...expanded.arbitrary, ...expanded.unmatched]
      : [{ property, value }]
    for (const declaration of declarations) {
      const target = parseCSSName(declaration.value.toLowerCase()) ? references : literals
      const important = 'important' in declaration && declaration.important
      target[declaration.property] = declaration.value + (important ? ' !important' : '')
    }
  }
  // Separate before compression: a literal 12px and var(--radius-3) can both become rounded-3,
  // but only the literal names a numeric scale step. Combining them would lose that distinction.
  return mergeClassNames(toTailwindV4(twirl(literals, options)), twirl(references, options))
}

export function mergeClassNames(...values: Array<string | undefined>): string | undefined {
  const className = values
    .flatMap((value) => (value ? splitWhitespace(value) : []))
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .join(' ')
  return className.length > 0 ? className : undefined
}

function serializeAttrs(node: DesignElement, options: SerializeHTMLOptions): string {
  const style = serializeStyle(node)
  const tailwindClass =
    options.style === 'tailwind'
      ? serializeTailwindClasses(node, options.themeVariables)
      : undefined
  const attrsWithoutStyle = { ...node.attrs }
  delete attrsWithoutStyle.style
  const sourceAttrs = options.style === 'tailwind' && tailwindClass ? attrsWithoutStyle : node.attrs
  const attrs: Record<string, string | undefined> = { ...sourceAttrs }
  if (tailwindClass) attrs.class = mergeClassNames(node.attrs.class, tailwindClass)
  if (style && options.style !== 'tailwind') attrs.style = style
  const serialized = Object.entries(attrs)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([name, value]) => `${name}="${escapeAttr(value)}"`)

  if (serialized.length === 0) return ''
  return ` ${serialized.join(' ')}`
}

function serializeElement(node: DesignElement, options: SerializeHTMLOptions): string {
  // SVG names such as `linearGradient` keep their case, as an SVG parser needs them.
  const tagName = node.tagName
  const attrs = serializeAttrs(node, options)
  if (VOID_ELEMENTS.has(tagName.toLowerCase())) return `<${tagName}${attrs}>`
  return `<${tagName}${attrs}>${node.children.map((child) => serializeNode(child, options)).join('')}</${tagName}>`
}

export function serializeNode(node: DesignNode, options: SerializeHTMLOptions = {}): string {
  return node.type === 'text' ? serializeText(node) : serializeElement(node, options)
}

export function serializeHTML(
  document: DesignDocument,
  options: SerializeHTMLOptions = {}
): string {
  const resolved: SerializeHTMLOptions = {
    ...options,
    themeVariables: options.themeVariables ?? document.tokens?.themeVariables()
  }
  return document.children.map((node) => serializeNode(node, resolved)).join('')
}
