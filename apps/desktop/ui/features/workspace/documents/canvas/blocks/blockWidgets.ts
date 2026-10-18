/** Render registered fenced blocks as interactive canvas widgets. */
import { syntaxTree } from '@codemirror/language';
import {
  EditorState,
  RangeSetBuilder,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import './katex.js';
import './mermaid.js';
import {
  MERMAID_CANVAS_HEIGHT,
  mountMermaidCanvas,
  type MermaidCanvasHandle,
} from './mermaidCanvas.js';
import { openMermaidFullscreen } from './mermaidFullscreen.js';
import { languageOf, modalityFor, type BlockModality } from './registry.js';
import { renderBlockSync } from './renderQueue.js';

const WIDGET_VERTICAL_PADDING = 16;
const widgetHandles = new WeakMap<HTMLElement, MermaidCanvasHandle>();

interface FenceParts {
  info: string;
  source: string;
  closed: boolean;
}

function fenceParts(node: SyntaxNode, read: (from: number, to: number) => string): FenceParts {
  let info = '';
  let source = '';
  let marks = 0;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'CodeInfo') info = read(child.from, child.to);
    else if (child.name === 'CodeText') source += read(child.from, child.to);
    else if (child.name === 'CodeMark') marks += 1;
  }
  return { info, source, closed: marks >= 2 };
}

function findEnclosingFencedCode(view: EditorView, host: HTMLElement): SyntaxNode | null {
  const pos = view.posAtDOM(host);
  const tree = syntaxTree(view.state);
  for (const side of [-1, 1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side);
    while (node && node.name !== 'FencedCode' && node.parent) node = node.parent;
    if (node?.name === 'FencedCode') return node;
  }
  return null;
}

function writeFenceText(view: EditorView, host: HTMLElement, next: string): void {
  if (view.state.readOnly) return;
  const fence = findEnclosingFencedCode(view, host);
  if (!fence) return;
  if (view.state.doc.sliceString(fence.from, fence.to) === next) return;
  view.dispatch({
    changes: { from: fence.from, to: fence.to, insert: next },
  });
}

class BlockWidget extends WidgetType {
  constructor(
    private readonly modality: BlockModality,
    private readonly source: string,
    private readonly fenceText: string,
    private readonly dark: boolean,
  ) {
    super();
  }

  eq(other: BlockWidget): boolean {
    return (
      other.modality.id === this.modality.id
      && other.fenceText === this.fenceText
      && other.dark === this.dark
    );
  }

  override get estimatedHeight(): number {
    if (this.modality.id === 'math' || this.modality.id === 'chem') {
      return 64;
    }
    return MERMAID_CANVAS_HEIGHT + WIDGET_VERTICAL_PADDING;
  }

  private ariaLabel(): string {
    const firstLine = this.source.trim().split('\n', 1)[0]?.trim() ?? '';
    return firstLine ? `Mermaid diagram: ${firstLine}` : 'Mermaid diagram';
  }

  private renderHtmlInto(dom: HTMLElement): void {
    const rendered = renderBlockSync(this.modality, this.source, { dark: this.dark });
    dom.replaceChildren();
    if (rendered.kind === 'svg') {
      const container = document.createElement('div');
      container.className = 'exec-doc-math-block';
      container.dataset.mathKind = this.modality.id;
      container.setAttribute('role', 'math');
      container.setAttribute('aria-label', this.source.trim());
      container.innerHTML = rendered.svg;
      dom.append(container);
      return;
    }
    const err = document.createElement('div');
    err.className = 'exec-doc-math-block exec-doc-math-error';
    err.setAttribute('role', 'math');
    err.title = rendered.message;
    const code = document.createElement('code');
    code.textContent = this.source;
    err.append(code);
    dom.append(err);
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.contentEditable = 'false';

    if (this.modality.id === 'math' || this.modality.id === 'chem') {
      wrapper.className = 'cm-exec-block cm-math-widget';
      this.renderHtmlInto(wrapper);
      return wrapper;
    }

    wrapper.className = 'cm-exec-block cm-mermaid-widget';
    const host = document.createElement('div');
    host.className = 'cm-mermaid-canvas';
    host.tabIndex = 0;
    wrapper.append(host);

    const ariaLabel = this.ariaLabel();
    const handle = mountMermaidCanvas(host, {
      diagram: renderBlockSync(this.modality, this.source, { dark: this.dark }),
      ariaLabel,
      source: this.fenceText,
      onSourceChange: view.state.readOnly ? undefined : (next) => writeFenceText(view, host, next),
      onExpand: (latestSource, latestLabel) => openMermaidFullscreen(latestSource, latestLabel),
    });
    widgetHandles.set(wrapper, handle);
    return wrapper;
  }

  override updateDOM(dom: HTMLElement): boolean {
    if (this.modality.id === 'math' || this.modality.id === 'chem') {
      if (!dom.classList.contains('cm-math-widget')) return false;
      this.renderHtmlInto(dom);
      return true;
    }
    const handle = widgetHandles.get(dom);
    if (!handle) return false;
    handle.updateSource(
      renderBlockSync(this.modality, this.source, { dark: this.dark }),
      this.fenceText,
      this.ariaLabel(),
    );
    return true;
  }

  override destroy(dom: HTMLElement): void {
    const handle = widgetHandles.get(dom);
    handle?.destroy();
    widgetHandles.delete(dom);
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

function buildDecorations(state: EditorState, dark: boolean): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const read = (from: number, to: number): string => state.doc.sliceString(from, to);
  const tree = syntaxTree(state);

  for (let node: SyntaxNode | null = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== 'FencedCode') continue;
    const { info, source, closed } = fenceParts(node, read);
    const modality = modalityFor(info);
    if (!modality || !closed || !source.trim()) continue;

    const fenceText = read(node.from, node.to);
    builder.add(
      node.from,
      node.to,
      Decoration.replace({
        widget: new BlockWidget(modality, source.trim(), fenceText, dark),
        block: true,
        inclusiveStart: true,
      }),
    );
  }
  return builder.finish();
}

/** Replace registered fenced blocks with an interactive diagram canvas. */
export function blockWidgets(dark: boolean): Extension {
  return StateField.define<DecorationSet>({
    create(state) {
      return buildDecorations(state, dark);
    },
    update(decorations, transaction) {
      if (
        transaction.docChanged
        || syntaxTree(transaction.startState) !== syntaxTree(transaction.state)
      ) {
        return buildDecorations(transaction.state, dark);
      }
      return decorations;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

/** Languages that currently render, for the insert menu and diagnostics. */
export { languageOf };
