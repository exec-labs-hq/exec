/**
 * Conceal the durable task markers the engine owns.
 *
 * A checklist line on disk really looks like this:
 *
 *     - [ ] Wire the retry queue <!-- exec:task=t3 -->
 *
 * The trailing comment is not decoration. `plan-identity.ts` parses it to map a
 * checklist item onto a sub-plan, and the Rust side writes it. Deleting it
 * silently orphans the task, so it must stay in the bytes.
 *
 * It is also noise no reader should have to look past. So it is hidden in the
 * view and left untouched in the document, and the hidden range is registered
 * as atomic: arrow keys step over it in one press instead of walking a caret
 * through characters that are not on screen.
 */
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

/**
 * Mirrors `TASK_LINE` in `console/cadence/plan-identity.ts`.
 *
 * These two must accept the same id shape. If they drift, this file hides a
 * marker the parser does not recognise, or shows one it does - either way the
 * person sees something inconsistent with what the engine acted on.
 */
const TASK_MARKER = /<!--\s*exec:task=[A-Za-z0-9._-]+\s*-->/g;

/** Leading space is swallowed too, so concealing does not leave a gap. */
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
      // Without this the caret can be placed inside text that is not rendered,
      // which reads to the person as the arrow key having done nothing.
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
