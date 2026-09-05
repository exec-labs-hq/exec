/**
 * Quiet, tabular styling for GFM tables.
 *
 * This adds a line class to every row inside a `Table` node so numbers align
 * and delimiters read calmly. It never rewrites the document - the pipes and
 * dashes remain the source of truth - so a table stays diff-friendly and the
 * engine parses the same bytes the user sees.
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

const tableLine = Decoration.line({ class: 'cm-exec-table' });

function buildDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const marked = new Set<number>();
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== 'Table') return;
        let pos = node.from;
        while (pos <= node.to) {
          const line = view.state.doc.lineAt(pos);
          if (!marked.has(line.from)) {
            marked.add(line.from);
            builder.add(line.from, line.from, tableLine);
          }
          if (line.to + 1 <= pos) break; // guard against a zero-length loop
          pos = line.to + 1;
        }
      },
    });
  }
  return builder.finish();
}

/** Style GFM table rows as a compact, tabular grid (text stays the truth). */
export function tableDecorations(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view);
      }

      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = buildDecorations(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}
