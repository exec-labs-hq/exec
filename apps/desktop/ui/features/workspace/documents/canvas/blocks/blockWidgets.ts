/** Render registered fenced blocks as framed widgets. */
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
  private disposed = false;

  constructor(
    private readonly modality: BlockModality,
    private readonly source: string,
    private readonly dark: boolean,
  ) {
    super();
  }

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
      view.requestMeasure();
    });
    return frame;
  }

  private editButton(view: EditorView, frame: HTMLElement): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-exec-block-action';
    button.textContent = 'Edit';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      if (view.state.readOnly) return;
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
    body.innerHTML = result.svg;
  }

  destroy(): void {
    this.disposed = true;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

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

    const from = view.state.doc.lineAt(node.from).from;
    const to = view.state.doc.lineAt(Math.max(node.from, node.to - 1)).to;
    builder.add(from, to, Decoration.replace({ widget: new BlockWidget(modality, source, dark), block: true }));
  }
  return builder.finish();
}

/** Replace registered fenced blocks with a rendered card outside selection. */
export function blockWidgets(dark: boolean): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, dark);
      }

      update(update: ViewUpdate): void {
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

/** Languages that currently render, for the insert menu and diagnostics. */
export { languageOf };
