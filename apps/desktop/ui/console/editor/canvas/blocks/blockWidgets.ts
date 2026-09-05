/**
 * Render registered fenced blocks as framed widgets.
 *
 * A fence whose language has a modality is replaced by a card: a quiet header
 * naming the block, and a body holding the rendered output. The fence bytes are
 * untouched, so the document a person shares is the document they wrote.
 *
 * The rule that makes this feel like an editor rather than a preview pane is
 * simple: a block whose text the selection is inside is not replaced. Put the
 * caret in a diagram and it becomes source you can type in; move the caret away
 * and it draws again. There is no mode to remember and no button to find.
 */
import { syntaxTree } from '@codemirror/language';
import { RangeSetBuilder, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { languageOf, modalityFor, type BlockModality } from './registry.js';
import { cachedRender, renderBlock } from './renderQueue.js';

interface FenceParts {
  info: string;
  source: string;
}

/** Pull the info string and body out of a `FencedCode` node. */
function fenceParts(node: SyntaxNode, read: (from: number, to: number) => string): FenceParts {
  let info = '';
  let source = '';
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'CodeInfo') info = read(child.from, child.to);
    else if (child.name === 'CodeText') source = read(child.from, child.to);
  }
  return { info, source };
}

class BlockWidget extends WidgetType {
  /** Set on destroy so a late render does not paint into a detached node. */
  private disposed = false;

  constructor(
    private readonly modality: BlockModality,
    private readonly source: string,
    private readonly dark: boolean,
  ) {
    super();
  }

  /**
   * Position is deliberately not compared. A widget whose identity changed
   * every time text above it moved would be torn down and re-rendered on every
   * keystroke elsewhere in the document.
   */
  eq(other: BlockWidget): boolean {
    return (
      other.modality.id === this.modality.id
      && other.source === this.source
      && other.dark === this.dark
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const frame = document.createElement('div');
    frame.className = 'cm-exec-block';

    const header = document.createElement('div');
    header.className = 'cm-exec-block-header';
    const label = document.createElement('span');
    label.className = 'cm-exec-block-label';
    label.textContent = this.modality.label;
    header.append(label, this.editButton(view, frame));
    frame.append(header);

    const body = document.createElement('div');
    frame.append(body);

    // A cached result paints in the same frame the widget is created in, so
    // scrolling back to a diagram shows the diagram, not a placeholder.
    const hit = cachedRender(this.modality, this.source, { dark: this.dark });
    if (hit) {
      this.paint(body, hit);
      return frame;
    }

    body.className = 'cm-exec-block-message';
    body.textContent = 'Drawing…';
    void renderBlock(this.modality, this.source, { dark: this.dark }).then((result) => {
      if (this.disposed || !body.isConnected) return;
      this.paint(body, result);
      // The frame changed height after layout, so the editor's cached line
      // heights are now wrong. Without this, later scrolling jumps.
      view.requestMeasure();
    });
    return frame;
  }

  /** Move the caret into the fence, which reveals its source in place. */
  private editButton(view: EditorView, frame: HTMLElement): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-exec-block-action';
    button.textContent = 'Edit';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      if (view.state.readOnly) return;
      // Resolved at click time rather than captured at construction: the widget
      // outlives edits above it, so a stored offset would be stale.
      const at = view.posAtDOM(frame);
      const line = view.state.doc.lineAt(at);
      view.dispatch({ selection: { anchor: Math.min(line.to + 1, view.state.doc.length) } });
      view.focus();
    });
    return button;
  }

  private paint(body: HTMLElement, result: { kind: 'svg'; svg: string } | { kind: 'error'; message: string }): void {
    if (result.kind === 'error') {
      body.className = 'cm-exec-block-message';
      body.textContent = result.message;
      return;
    }
    body.className = 'cm-exec-block-body';
    // Sanitised in `sanitize.ts` immediately before this point: no script,
    // no foreignObject, no event handlers, no unvetted URL schemes.
    body.innerHTML = result.svg;
  }

  destroy(): void {
    this.disposed = true;
  }

  /** The frame owns interaction; the editor should not treat clicks as caret moves. */
  ignoreEvent(): boolean {
    return false;
  }
}

/** A fence the caret or selection is inside stays source, so it can be edited. */
function selectionTouches(view: EditorView, from: number, to: number): boolean {
  return view.state.selection.ranges.some((range) => range.to >= from && range.from <= to);
}

function buildDecorations(view: EditorView, dark: boolean): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const read = (from: number, to: number): string => view.state.doc.sliceString(from, to);
  const tree = syntaxTree(view.state);

  for (let node: SyntaxNode | null = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== 'FencedCode') continue;
    const { info, source } = fenceParts(node, read);
    const modality = modalityFor(info);
    if (!modality || !source.trim()) continue;
    if (selectionTouches(view, node.from, node.to)) continue;

    // Replace whole lines. A block widget spanning a partial line leaves the
    // rest of that line rendered beside the card.
    const from = view.state.doc.lineAt(node.from).from;
    const to = view.state.doc.lineAt(Math.max(node.from, node.to - 1)).to;
    builder.add(from, to, Decoration.replace({ widget: new BlockWidget(modality, source, dark), block: true }));
  }
  return builder.finish();
}

/**
 * Replace fenced blocks that have a registered modality with rendered cards.
 *
 * `dark` is passed in rather than read from the DOM so the extension is a pure
 * function of its configuration, and the hook can reconfigure it through a
 * compartment without rebuilding the view.
 */
export function blockWidgets(dark: boolean): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, dark);
      }

      update(update: ViewUpdate): void {
        // Selection is in the dependency list because it decides whether a
        // block shows as a card or as source.
        if (
          update.docChanged
          || update.selectionSet
          || update.viewportChanged
          || syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = buildDecorations(update.view, dark);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/** Languages that currently render, for the insert menu and for diagnostics. */
export { languageOf };
