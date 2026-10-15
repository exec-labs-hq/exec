import { describe, expect, test } from 'bun:test'

import { toTailwindV4 } from '#dom-css/export/tailwind-v4'

describe('toTailwindV4', () => {
  test('rewrites v3 numeric steps as the pixels they stood for', () => {
    expect(toTailwindV4('rounded-3 text-7 tracking-1')).toBe('rounded-[12px] text-[28px] tracking-[4px]')
  })

  test('rewrites one-pixel and per-corner utilities', () => {
    expect(toTailwindV4('rounded-px rounded-tl-4 rounded-ss-2')).toBe(
      'rounded-[1px] rounded-tl-[16px] rounded-ss-[8px]'
    )
  })

  test('keeps the sign of a negative letter spacing', () => {
    expect(toTailwindV4('-tracking-1')).toBe('tracking-[-4px]')
  })

  test('keeps names Tailwind v4 defines and unrelated utilities', () => {
    const classes = 'rounded-lg rounded-full text-2xl text-red-500 text-[22px] tracking-widest gap-3 w-75'
    expect(toTailwindV4(classes)).toBe(classes)
  })
})
