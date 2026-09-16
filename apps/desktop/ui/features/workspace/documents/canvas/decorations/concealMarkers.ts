/** Conceal durable task markers in the view without changing document bytes. */
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

const TASK_MARKER = /<!--\s*exec:task=[A-Za-z0-9._-]+\s*-->/g;
const WITH_LEADING_SPACE = /[ \t]*<!--\s*exec:task=[A-Za-z0-9._-]+\s*-->/g;
const hidden = Decoration.replace({});

function buildDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    WITH_LEADING_SPACE.lastIndex = 0;
    for (let match = WITH_LEADING_SPACE.exec(text); match; match = WITH_LEADING_SPACE.exec(text)) {
      builder.add(from + match.index, from + match.index + match[0].length, hidden);
    }
  }
  return builder.finish();
}

/** Hide `<!-- exec:task=NN -->` without removing it from the document. */
export function concealMarkers(): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = buildDecorations(update.view);
        }
      }
    },
    {
      decorations: (plugin_) => plugin_.decorations,
      provide: (plugin_) =>
        EditorView.atomicRanges.of(
          (view) => view.plugin(plugin_)?.decorations ?? Decoration.none,
        ),
    },
  );
  return plugin;
}

/** Strip every task marker from `text`. For labels and outlines, not for disk. */
export function withoutTaskMarkers(text: string): string {
  return text.replace(TASK_MARKER, '').trimEnd();
}
