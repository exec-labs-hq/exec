/**
 * The derived structure of a plan document.
 *
 * `plan.md` stays the only source of truth. This module reads the parse tree
 * and produces an addressable view of it - sections, blocks, headings - which
 * three consumers share:
 *
 *   - the rail's Contents list, for navigation
 *   - the structured edit protocol, for targeting an agent's change
 *   - `Fix with AI`, for turning a review finding into one addressed edit
 *
 * Deriving it once is the point. If navigation and editing each grew their own
 * notion of "where a section is", the two would drift, and the drift would show
 * up as an agent editing a block the person was not looking at.
 *
 * Addresses are never persisted. `s2/s1/p3` means "the third block of the first
 * subsection of the second section", which is stable while the shape of the
 * document is stable and meaningless once it is not. Correctness does not rest
 * on the address: it rests on the content hash that travels with it.
 */
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { contentHash } from './hash.js';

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

export const EMPTY_STRUCTURE: CanvasStructure = { blocks: [], headings: [] };

/** Top-level parse-tree node names mapped onto the kinds this model exposes. */
const BLOCK_KINDS: Record<string, CanvasBlockKind> = {
  ATXHeading1: 'heading',
  ATXHeading2: 'heading',
  ATXHeading3: 'heading',
  ATXHeading4: 'heading',
  ATXHeading5: 'heading',
  ATXHeading6: 'heading',
  SetextHeading1: 'heading',
  SetextHeading2: 'heading',
  Paragraph: 'paragraph',
  BulletList: 'list',
  OrderedList: 'list',
  FencedCode: 'code',
  CodeBlock: 'code',
  Table: 'table',
  Blockquote: 'quote',
  HorizontalRule: 'rule',
  HTMLBlock: 'html',
  CommentBlock: 'html',
};

/** Heading level from a node name, or 0 when the node is not a heading. */
export function headingLevel(nodeName: string): number {
  const match = /^(?:ATX|Setext)Heading([1-6])$/.exec(nodeName);
  return match ? Number(match[1]) : 0;
}

/** Heading text with leading `#`s, trailing `#`s, and whitespace removed. */
function headingText(raw: string): string {
  return raw
    .replace(/^\s{0,3}#{1,6}\s*/, '')
    .replace(/\s+#*\s*$/, '')
    .trim();
}

/** A short, human-meaningful label for a non-heading block. */
function firstLine(raw: string): string {
  return raw.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * Derive the structure of the document in `state`.
 *
 * One linear pass over the top-level children of the tree. Nested blocks are
 * deliberately not addressed: a list item inside a list is edited by replacing
 * the list, which keeps the address space shallow enough to stay stable while
 * a person is typing.
 */
export function deriveStructure(state: EditorState): CanvasStructure {
  const tree = syntaxTree(state);
  const blocks: CanvasBlock[] = [];
  const headings: CanvasHeading[] = [];
  // One counter per open heading level, so `s2/s1` is the first subsection of
  // the second section. Entries are (level, index).
  const sections: { level: number; index: number }[] = [];
  let blockCounter = 0;

  const sectionPath = (): string => sections.map((entry) => `s${entry.index}`).join('/');

  for (let node: SyntaxNode | null = tree.topNode.firstChild; node; node = node.nextSibling) {
    const kind = BLOCK_KINDS[node.name];
    if (!kind) continue;

    const raw = state.doc.sliceString(node.from, node.to);
    const level = headingLevel(node.name);

    if (level > 0) {
      // Close every section at or below this heading's level, then open one.
      while (sections.length > 0 && sections[sections.length - 1]!.level >= level) {
        sections.pop();
      }
      // A jump from H1 straight to H3 nests rather than inventing an H2, so a
      // sloppily levelled document still produces a usable tree.
      const parentIndex = sections.length;
      const siblingIndex = countSiblings(blocks, parentIndex) + 1;
      sections.push({ level, index: siblingIndex });
      blockCounter = 0;

      const address = sectionPath();
      const text = headingText(raw);
      blocks.push({
        address,
        kind,
        from: node.from,
        to: node.to,
        hash: contentHash(raw),
        level,
        text,
      });
      headings.push({ address, level, text, from: node.from });
      continue;
    }

    blockCounter += 1;
    const path = sectionPath();
    blocks.push({
      address: path ? `${path}/p${blockCounter}` : `p${blockCounter}`,
      kind,
      from: node.from,
      to: node.to,
      hash: contentHash(raw),
      level: 0,
      text: firstLine(raw),
    });
  }

  return { blocks, headings };
}

/**
 * How many headings already sit at `depth`, so the next one can number itself.
 *
 * Counted from the blocks emitted so far rather than from a parallel counter
 * stack: a counter stack has to be reset on every pop, and forgetting one reset
 * is how sibling numbering silently restarts mid-document.
 */
function countSiblings(blocks: CanvasBlock[], depth: number): number {
  let count = 0;
  for (const block of blocks) {
    if (block.level === 0) continue;
    // A heading's address has one segment per open section, so its depth is
    // the number of separators before its own segment.
    if (block.address.split('/').length - 1 === depth) count += 1;
  }
  return count;
}

/** The block containing `pos`, or null when `pos` sits between blocks. */
export function blockAt(structure: CanvasStructure, pos: number): CanvasBlock | null {
  for (const block of structure.blocks) {
    if (pos >= block.from && pos <= block.to) return block;
  }
  return null;
}

/** Look a block up by the address an agent was given. */
export function blockByAddress(
  structure: CanvasStructure,
  address: string,
): CanvasBlock | null {
  return structure.blocks.find((block) => block.address === address) ?? null;
}

/**
 * The heading whose section contains `pos`.
 *
 * Used for scroll-spy, so it answers "which section am I reading" rather than
 * "which heading is nearest": the last heading at or before the position.
 */
export function headingAt(structure: CanvasStructure, pos: number): CanvasHeading | null {
  let found: CanvasHeading | null = null;
  for (const heading of structure.headings) {
    if (heading.from > pos) break;
    found = heading;
  }
  return found;
}
