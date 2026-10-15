// Extracted from upstream open-pencil 1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c,
// packages/vue/src/controls/layout/helpers.ts (staged sha256 aa00ef90f894ab28eb2478abe95b608e21c17a90ddd34c004f8c8e06b8823aed).
// Retained spans (inclusive): 23, 38-48, 50-60. Only the import line differs (package rename, type-only).
import type { LayoutAlign, LayoutCounterAlign } from '@exec-studio/scene-graph'

export type AlignCell = { primary: LayoutAlign; counter: LayoutCounterAlign }

export const ALIGN_HORIZONTAL: AlignCell[] = [
  { primary: 'MIN', counter: 'MIN' },
  { primary: 'CENTER', counter: 'MIN' },
  { primary: 'MAX', counter: 'MIN' },
  { primary: 'MIN', counter: 'CENTER' },
  { primary: 'CENTER', counter: 'CENTER' },
  { primary: 'MAX', counter: 'CENTER' },
  { primary: 'MIN', counter: 'MAX' },
  { primary: 'CENTER', counter: 'MAX' },
  { primary: 'MAX', counter: 'MAX' }
]

export const ALIGN_VERTICAL: AlignCell[] = [
  { primary: 'MIN', counter: 'MIN' },
  { primary: 'MIN', counter: 'CENTER' },
  { primary: 'MIN', counter: 'MAX' },
  { primary: 'CENTER', counter: 'MIN' },
  { primary: 'CENTER', counter: 'CENTER' },
  { primary: 'CENTER', counter: 'MAX' },
  { primary: 'MAX', counter: 'MIN' },
  { primary: 'MAX', counter: 'CENTER' },
  { primary: 'MAX', counter: 'MAX' }
]
