import { describe, expect, test } from 'vitest'
import { createDefaultNode, type SceneNode } from '@exec-studio/scene-graph'
import { decodeNodeFromYjs, encodeNodeForYjs } from '../src/codec'
import {
  decodeNodeFromYjs as originalDecode, encodeNodeForYjs as originalEncode,
} from './fixtures/codec-before-primitive-optimization'

const originalClone = globalThis.structuredClone

function measurePrimitives<T>(operation: () => T) {
  let primitives = 0
  let compound = 0
  globalThis.structuredClone = ((value: unknown, options?: StructuredSerializeOptions) => {
    if (value === null || ['string', 'number', 'boolean', 'undefined', 'bigint'].includes(typeof value)) {
      primitives++
    } else {
      compound++
    }
    return originalClone(value, options)
  }) as typeof structuredClone
  try { return { value: operation(), counts: () => ({ primitives, compound }) } }
  finally { globalThis.structuredClone = originalClone }
}

function rectangle(props: Partial<SceneNode> = {}) {
  return createDefaultNode(() => 'codec:rectangle', 'RECTANGLE', props)
}

describe('actual node codec primitive work', () => {
  test('real node encode and decode preserve values without serializing immutable fields', () => {
    const node = rectangle({ name: 'Codec rectangle', x: 12, y: -8, width: 80, height: 50 })
    const expected = originalEncode(node)
    const observed = measurePrimitives(() => {
      const encoded = encodeNodeForYjs(node)
      return { encoded, decoded: decodeNodeFromYjs(new Map(Object.entries(encoded))) }
    })
    console.log(`CODEC_PRIMITIVE_WORK=${JSON.stringify(observed.counts())}`)
    expect(observed.value.encoded).toEqual(expected)
    expect(observed.value.decoded).toEqual(originalDecode(new Map(Object.entries(expected))))
    for (const key of ['parentId', 'childIds', 'parents', 'orderKey', 'page', 'textPicture']) {
      expect(observed.value.encoded).not.toHaveProperty(key)
    }
    expect(observed.counts().compound).toBeGreaterThan(0)
    expect(observed.counts().primitives).toBe(0)
  })

  test('mutable fields and typed geometry keep independent ownership in both directions', () => {
    const node = rectangle({
      fillGeometry: [{ windingRule: 'NONZERO', commandsBlob: new Uint8Array([1, 2, 3]) }],
    })
    node.source.fig.rawNodeFields = { nested: { values: [1, 2] } }
    node.instanceOverrides.self.set('opacity', undefined)
    node.instanceOverrides.descendants.set('child:1', new Map([['fills', [{ opacity: 0.5 }]]]))
    const encoded = encodeNodeForYjs(node)
    expect(encoded).toEqual(originalEncode(node))
    const encodedGeometry = encoded.fillGeometry as SceneNode['fillGeometry']
    const encodedSource = encoded.source as SceneNode['source']
    expect(encodedGeometry[0].commandsBlob).not.toBe(node.fillGeometry[0].commandsBlob)
    expect(encodedSource.fig.rawNodeFields.nested).not.toBe(node.source.fig.rawNodeFields.nested)
    const decoded = decodeNodeFromYjs(new Map(Object.entries(encoded)))
    expect(decoded.fillGeometry).toEqual(node.fillGeometry)
    expect(decoded.fillGeometry![0].commandsBlob).not.toBe(node.fillGeometry[0].commandsBlob)
    expect(decoded.fillGeometry![0].commandsBlob).not.toBe(
      (encoded.fillGeometry as SceneNode['fillGeometry'])[0].commandsBlob,
    )
    expect(decoded.source).toEqual(node.source)
    expect(decoded.source).not.toBe(encoded.source)
    expect(decoded.instanceOverrides).toEqual(node.instanceOverrides)
    expect(decoded.instanceOverrides!.descendants.get('child:1')).not.toBe(
      node.instanceOverrides.descendants.get('child:1'),
    )
    decoded.fillGeometry![0].commandsBlob[0] = 99
    const nested = decoded.source!.fig.rawNodeFields.nested as { values: number[] }
    nested.values.push(3)
    expect(node.fillGeometry[0].commandsBlob[0]).toBe(1)
    expect((encoded.fillGeometry as SceneNode['fillGeometry'])[0].commandsBlob[0]).toBe(1)
    expect(node.source.fig.rawNodeFields).toEqual({ nested: { values: [1, 2] } })
    expect((encoded.source as SceneNode['source']).fig.rawNodeFields).toEqual(node.source.fig.rawNodeFields)
    encodedGeometry[0].commandsBlob[0] = 77
    const encodedNested = encodedSource.fig.rawNodeFields.nested as { values: number[] }
    encodedNested.values.push(4)
    expect(node.fillGeometry[0].commandsBlob[0]).toBe(1)
    expect(node.source.fig.rawNodeFields).toEqual({ nested: { values: [1, 2] } })
  })

  test('numeric and scalar edge values retain structured-clone semantics', () => {
    const values = [null, undefined, '', true, -0, NaN, Infinity, -Infinity, 9007199254740993n]
    for (const value of values) {
      const node = Object.assign(rectangle(), { codecScalar: value })
      const encoded = encodeNodeForYjs(node)
      const decoded = decodeNodeFromYjs(new Map(Object.entries(encoded))) as Record<string, unknown>
      expect(Object.is(encoded.codecScalar, originalClone(value))).toBe(true)
      expect(Object.is(decoded.codecScalar, originalClone(value))).toBe(true)
    }
  })

  test('unsupported values preserve original errors rather than becoming admissible', () => {
    for (const value of [Symbol('unsupported'), () => undefined]) {
      expect(() => originalClone(value)).toThrow()
      expect(() => encodeNodeForYjs(Object.assign(rectangle(), { codecUnsupported: value }))).toThrow()
      expect(() => decodeNodeFromYjs(new Map([['codecUnsupported', value]]))).toThrow()
    }
  })

  test('cyclic compound values, boxed scalars and collection types retain native cloning', () => {
    const cyclic: { owner?: unknown } = {}
    cyclic.owner = cyclic
    const value = { cyclic, boxed: Object(7), map: new Map([['x', new Set([1, 2])]]) }
    const node = Object.assign(rectangle(), { codecCompound: value })
    const encoded = encodeNodeForYjs(node)
    const expected = originalEncode(node)
    expect(encoded).toEqual(expected)
    const cloned = encoded.codecCompound as typeof value
    expect(cloned).not.toBe(value)
    expect(cloned.cyclic).not.toBe(cyclic)
    expect(cloned.cyclic.owner).toBe(cloned.cyclic)
    expect(cloned.boxed).not.toBe(value.boxed)
    expect(cloned.map).not.toBe(value.map)
    expect(cloned.map.get('x')).not.toBe(value.map.get('x'))
    const decoded = decodeNodeFromYjs(new Map(Object.entries(encoded))) as Record<string, unknown>
    expect(decoded).toEqual(originalDecode(new Map(Object.entries(expected))))
    expect(decoded.codecCompound).not.toBe(cloned)
  })
})
