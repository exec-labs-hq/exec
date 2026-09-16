/** Live visual status marks for GFM task list items. */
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
    return other.checked === this.checked;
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
        const start = bullet && bullet.name === 'ListMark' ? bullet.from : node.from;
        let end = node.to;
        while (end < doc.length && /[ \t]/.test(doc.sliceString(end, end + 1))) end += 1;
        const checked = doc.sliceString(node.from, node.to).toLowerCase() === '[x]';
        builder.add(
          start,
          end,
          Decoration.replace({ widget: new TaskStatusWidget(checked) }),
        );
      },
    });
  }
  return builder.finish();
}

/** Render task markers as a status mark while leaving the document unchanged. */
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
