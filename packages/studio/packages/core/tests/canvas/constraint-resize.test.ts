import { readFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { resolve } from 'node:path'

import { SkiaRenderer } from '@exec-studio/core'
import { initCanvasKit, renderNodesToImage } from '@exec-studio/core/io'
import { materializeDocument } from '@exec-studio/fig'

import { expectDefined } from '../helpers/assert'
import { absoluteConstraintRecords } from '../helpers/fig/absolute-constraints'
import { FIXTURES } from '../helpers/fig/fixtures'

test('absolute resize constraints match native Figma pixels', async () => {
  const { graph, sources } = materializeDocument(absoluteConstraintRecords())
  const ck = await initCanvasKit()
  const renderer = new SkiaRenderer(ck, expectDefined(ck.MakeSurface(1, 1)))
  const root = expectDefined(sources.get('1:4'))
  const decode = (bytes: Uint8Array) => {
    const image = expectDefined(ck.MakeImageFromEncoded(bytes))
    try {
      expect([image.width(), image.height()]).toEqual([200, 120])
      return image.readPixels(0, 0, {
        width: 200,
        height: 120,
        alphaType: ck.AlphaType.Unpremul,
        colorType: ck.ColorType.RGBA_8888,
        colorSpace: ck.ColorSpace.SRGB
      })
    } finally {
      image.delete()
    }
  }
  try {
    const png = expectDefined(
      renderNodesToImage(ck, renderer, graph, graph.getPages()[0].id, [root], {
        scale: 1,
        format: 'PNG',
        trimTransparent: false
      })
    )
    const native = new Uint8Array(
      await readFile(resolve(FIXTURES, 'absolute-constraint-figma.png')).then((bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    )
    expect(decode(png)).toEqual(decode(native))
  } finally {
    renderer.destroy()
  }
})
