/** Pure addressable structure contracts derived from Markdown source bytes. */

export type CanvasBlockKind =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'code'
  | 'table'
  | 'quote'
  | 'rule'
  | 'html';

export interface CanvasBlock {
  /** Derived path, e.g. `s2/s1/p3`. A heading's address is its section path. */
  address: string;
  kind: CanvasBlockKind;
  /** Document offsets of the exact bytes this block owns. */
  from: number;
  to: number;
  /** Hash of `doc.sliceString(from, to)`, the guard for a targeted edit. */
  hash: string;
  /** 1 to 6 for a heading, 0 for everything else. */
  level: number;
  /** Heading text with its markers stripped; the first line otherwise. */
  text: string;
}

export interface CanvasHeading {
  address: string;
  level: number;
  text: string;
  /** Offset of the heading line, for scrolling to it. */
  from: number;
}

export interface CanvasStructure {
  blocks: CanvasBlock[];
  headings: CanvasHeading[];
}
