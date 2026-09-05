/**
 * Vertical rhythm and block identity, as line classes.
 *
 * Space between blocks is margin on a line, never line-height. A heading with
 * an inflated line box puts its glyphs in the middle of a tall empty strip, so
 * the caret lands away from the text and clicking the line feels imprecise.
 *
 * Everything here is one pass over the top-level children of the tree, and the
 * classes for a line are merged before they are emitted. Emitting one
 * decoration per class would mean several ranges sharing a position, which is
 * exactly where range-set ordering bugs come from.
 */
import { syntaxTree } from '@codemirror/language';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { headingLevel } from '../structure/model.js';

/** Class sets per top-level node kind: [first line, middle lines, last line]. */
function classesFor(node: SyntaxNode): { first: string[]; body: string[]; last: string[] } | null {
  const level = headingLevel(node.name);
  if (level > 0) return { first: [`cm-exec-h${level}`], body: [], last: [] };

  switch (node.name) {
    case 'Paragraph':
      return { first: ['cm-exec-paragraph-start'], body: [], last: [] };
    case 'BulletList':
    case 'OrderedList':
      return { first: ['cm-exec-list-start'], body: [], last: [] };
    case 'Blockquote':
      return { first: ['cm-exec-quote', 'cm-exec-quote-start'], body: ['cm-exec-quote'], last: ['cm-exec-quote'] };
    case 'HorizontalRule':
      return { first: ['cm-exec-rule'], body: [], last: [] };
    case 'Table':
      return { first: ['cm-exec-table'], body: ['cm-exec-table'], last: ['cm-exec-table'] };
    case 'FencedCode':
    case 'CodeBlock':
      // A fence that is not being rendered as a diagram still reads as a block.
      // When it *is* rendered, a block-level replace hides these lines outright,
      // so the two never need to know about each other.
      return {
        first: ['cm-exec-fence', 'cm-exec-fence-first'],
        body: ['cm-exec-fence'],
        last: ['cm-exec-fence', 'cm-exec-fence-last'],
      };
    default:
      return null;
  }
}

function buildDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const tree = syntaxTree(state);
  // Line start offset -> classes. Merged first, emitted once, so the builder
  // only ever sees strictly increasing positions.
  const perLine = new Map<number, Set<string>>();

  const add = (lineFrom: number, classes: string[]): void => {
    if (classes.length === 0) return;
    let set = perLine.get(lineFrom);
    if (!set) {
      set = new Set<string>();
      perLine.set(lineFrom, set);
    }
    for (const className of classes) set.add(className);
  };

  for (let node: SyntaxNode | null = tree.topNode.firstChild; node; node = node.nextSibling) {
    const classes = classesFor(node);
    if (!classes) continue;
    const firstLine = state.doc.lineAt(node.from);
    const lastLine = state.doc.lineAt(Math.max(node.from, node.to - 1));
    add(firstLine.from, classes.first);
    if (lastLine.number > firstLine.number) {
      for (let number = firstLine.number + 1; number < lastLine.number; number += 1) {
        add(state.doc.line(number).from, classes.body);
      }
      add(lastLine.from, classes.last);
    }
  }

  const builder = new RangeSetBuilder<Decoration>();
  for (const lineFrom of [...perLine.keys()].sort((left, right) => left - right)) {
    const classes = [...perLine.get(lineFrom)!].join(' ');
    builder.add(lineFrom, lineFrom, Decoration.line({ class: classes }));
  }
  return builder.finish();
}

/**
 * Apply block-level line classes for spacing, headings, quotes, and tables.
 *
 * This runs over the whole document rather than the viewport: the work is one
 * step per top-level block, and scoping it to the viewport would recompute on
 * every scroll for no measurable saving.
 */
export function blockLayout(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
          this.decorations = buildDecorations(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}
