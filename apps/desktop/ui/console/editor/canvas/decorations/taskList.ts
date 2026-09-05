/**
 * Live checkboxes for GFM task list items.
 *
 * The raw markdown remains the truth. This replaces the rendered span of a
 * task marker with a quiet status mark. The coding harness owns every real
 * task transition through its progress files, so this surface never toggles a
 * task or offers a person a second writer.
 *
 * The replaced span deliberately covers the list bullet as well as the marker.
 * Replacing only `[ ]` leaves the `-` stranded in front of the checkbox, which
 * is how the previous implementation rendered every checklist as a dash
 * followed by a box.
 */
import { syntaxTree } from '@codemirror/language';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

class TaskStatusWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
  ) {
    super();
  }

  eq(other: TaskStatusWidget): boolean {
    return (
      other.checked === this.checked
    );
  }

  toDOM(): HTMLElement {
    const box = document.createElement('span');
    box.className = 'cm-exec-task';
    box.setAttribute('data-checked', String(this.checked));
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', this.checked ? 'Completed task' : 'Task not completed');
    box.setAttribute('title', 'Updated automatically as work is completed');
    box.textContent = this.checked ? '\u2713' : '';
    return box;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** Walk up to the `ListItem` that owns a task marker. */
function listItemOf(node: SyntaxNode): SyntaxNode | null {
  for (let current: SyntaxNode | null = node.parent; current; current = current.parent) {
    if (current.name === 'ListItem') return current;
  }
  return null;
}

function buildDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const { doc } = view.state;
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== 'TaskMarker') return;
        const item = listItemOf(node.node);
        const bullet = item?.firstChild;
        // Start at the list bullet when there is one, so `- [ ]` is replaced as
        // a unit. A task marker outside a list item still renders on its own.
        const start = bullet && bullet.name === 'ListMark' ? bullet.from : node.from;

        // Swallow the run of spaces after the marker: the widget carries its
        // own trailing gap, and a leftover space doubles it.
        let end = node.to;
        while (end < doc.length && /[ \t]/.test(doc.sliceString(end, end + 1))) end += 1;

        const checked = doc.sliceString(node.from, node.to).toLowerCase() === '[x]';
        builder.add(
          start,
          end,
          Decoration.replace({
            widget: new TaskStatusWidget(checked),
          }),
        );
      },
    });
  }
  return builder.finish();
}

/** Render `- [ ]` / `- [x]` as a status mark, leaving the document unchanged. */
export function taskList(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view);
      }

      update(update: ViewUpdate): void {
        if (
          update.docChanged
          || update.viewportChanged
          || syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = buildDecorations(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}
