import { describe, expect, test } from 'bun:test'

import { isPresentedAudioClip } from '../src/media'

describe('isPresentedAudioClip', () => {
  const hash = 'a'.repeat(40)
  test('a ready audio file is shown as a card', () => {
    expect(isPresentedAudioClip({ kind: 'audio', hash, ext: 'wav' })).toBe(true)
  })
  test('anything still generating, without a file, or not audio is not', () => {
    expect(isPresentedAudioClip({ kind: 'audio', hash })).toBe(false)
    expect(isPresentedAudioClip({ kind: 'audio', pending: true, hash, ext: 'wav' })).toBe(false)
    expect(isPresentedAudioClip({ kind: 'video', hash, ext: 'mp4' })).toBe(false)
    expect(isPresentedAudioClip(null)).toBe(false)
    expect(isPresentedAudioClip(undefined)).toBe(false)
  })
})
