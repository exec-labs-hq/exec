/**
 * Fixed-height interactive canvas frame for Mermaid diagrams: drag-pan,
 * wheel/button/keyboard zoom, reset-to-fit, fullscreen, and inline split-pane
 * source editor.
 */
import type { EditorView } from '@codemirror/view';
import { renderMermaid } from './mermaid.js';
import { attachCanvasInteractions, mountCanvasClusters } from './mermaidCanvasControls.js';
import { createMermaidSourceEditor, extractMermaidBody } from './mermaidSourceEditor.js';
import type { BlockRenderResult } from './registry.js';

export { extractMermaidBody };
export const MERMAID_CANVAS_HEIGHT = 480;

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
const BUTTON_ZOOM_FACTOR = 1.2;
const FIT_MARGIN_PX = 16;

export type DiagramInput =
  | BlockRenderResult
  | { svg: string; width: number; height: number; error?: undefined }
  | { error: string; svg?: undefined };

export interface MermaidCanvasOptions {
  diagram: DiagramInput;
  ariaLabel: string;
  source?: string;
  onSourceChange?: (next: string) => void;
  onExpand?: (currentSource: string, ariaLabel: string) => void;
  onClose?: () => void;
}

export interface MermaidCanvasHandle {
  updateSource(diagram: DiagramInput, sourceText: string, ariaLabel?: string): void;
  destroy(): void;
}

function normalizeDiagram(input: DiagramInput): BlockRenderResult {
  if ('kind' in input) return input;
  if (input.error !== undefined) return { kind: 'error', message: input.error };
  return { kind: 'svg', svg: input.svg, width: input.width, height: input.height };
}

function diagramKey(diagram: BlockRenderResult): string {
  return diagram.kind === 'svg'
    ? `svg:${diagram.width}:${diagram.height}:${diagram.svg}`
    : `err:${diagram.message}`;
}

export function mountMermaidCanvas(
  host: HTMLElement,
  opts: MermaidCanvasOptions,
): MermaidCanvasHandle {
  host.replaceChildren();
  host.classList.add('cm-mermaid-canvas');
  host.tabIndex = 0;

  const editingEnabled = Boolean(opts.source !== undefined && opts.onSourceChange);
  const editorPanel = document.createElement('div');
  editorPanel.className = 'cm-mermaid-canvas-editor';

  const viewport = document.createElement('div');
  viewport.className = 'cm-mermaid-canvas-viewport';

  const stage = document.createElement('div');
  stage.className = 'cm-mermaid-canvas-stage';

  viewport.append(stage);
  if (editingEnabled) host.append(editorPanel);
  host.append(viewport);

  let editing = false;
  let innerView: EditorView | null = null;
  let currentSource = opts.source ?? '';
  let currentAriaLabel = opts.ariaLabel;
  let lastKey = '';

  const state = { zoom: 1, panX: 0, panY: 0 };
  let svg: SVGSVGElement | null = null;
  let naturalW = 0;
  let naturalH = 0;
  let fitZoom = ZOOM_MIN;
  let isFitted = true;
  let lastViewportW = 0;
  let lastViewportH = 0;

  function applyTransform(): void {
    if (svg && naturalW > 0) {
      svg.style.width = `${naturalW * state.zoom}px`;
      svg.style.height = `${naturalH * state.zoom}px`;
    }
    stage.style.transform = `translate(${state.panX}px, ${state.panY}px)`;
  }

  function computeFitZoom(vw: number, vh: number): number {
    const availW = Math.max(1, vw - FIT_MARGIN_PX * 2);
    const availH = Math.max(1, vh - FIT_MARGIN_PX * 2);
    return Math.min(availW / naturalW, availH / naturalH);
  }

  function clampZoom(z: number): number {
    return Math.max(Math.min(ZOOM_MIN, fitZoom), Math.min(ZOOM_MAX, z));
  }

  function fitToViewport(): void {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    isFitted = true;
    if (naturalW <= 0 || naturalH <= 0 || vw <= 0 || vh <= 0) {
      applyTransform();
      return;
    }
    lastViewportW = vw;
    lastViewportH = vh;
    fitZoom = computeFitZoom(vw, vh);
    state.zoom = clampZoom(fitZoom);
    state.panX = (vw - naturalW * state.zoom) / 2;
    state.panY = (vh - naturalH * state.zoom) / 2;
    applyTransform();
  }

  function zoomAt(clientX: number, clientY: number, factor: number): void {
    const rect = viewport.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const stageX = (localX - state.panX) / state.zoom;
    const stageY = (localY - state.panY) / state.zoom;
    const next = clampZoom(state.zoom * factor);
    if (next === state.zoom) return;
    isFitted = false;
    state.zoom = next;
    state.panX = localX - stageX * next;
    state.panY = localY - stageY * next;
    applyTransform();
  }

  function zoomAtCenter(factor: number): void {
    const rect = viewport.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  const flushSourceChange = (): void => {
    if (!innerView || !opts.onSourceChange) return;
    const next = innerView.state.doc.toString();
    if (next === currentSource) return;
    currentSource = next;
    show(renderMermaid(extractMermaidBody(next).trim()));
    opts.onSourceChange(next);
  };

  const setEditing = (next: boolean): void => {
    if (editing === next) return;
    if (!next) flushSourceChange();
    editing = next;
    host.classList.toggle('is-editing', editing);
    if (editing && !innerView && editingEnabled) {
      innerView = createMermaidSourceEditor(editorPanel, currentSource, flushSourceChange);
    }
    clusters.updateEditButton(editing);
    requestAnimationFrame(fitToViewport);
    if (editing && innerView) innerView.focus();
    else host.focus();
  };

  const clusters = mountCanvasClusters(host, {
    editingEnabled,
    onToggleEdit: () => setEditing(!editing),
    onClose: opts.onClose,
    onExpand: opts.onExpand ? () => opts.onExpand?.(currentSource, currentAriaLabel) : undefined,
    onReset: fitToViewport,
    onZoomIn: () => zoomAtCenter(BUTTON_ZOOM_FACTOR),
    onZoomOut: () => zoomAtCenter(1 / BUTTON_ZOOM_FACTOR),
  });

  attachCanvasInteractions(host, viewport, {
    panBy: (dx, dy) => { isFitted = false; state.panX += dx; state.panY += dy; applyTransform(); },
    setPan: (x, y) => { isFitted = false; state.panX = x; state.panY = y; applyTransform(); },
    getPan: () => ({ x: state.panX, y: state.panY }),
    zoomAt,
    zoomAtCenter,
    fitToViewport,
    toggleEditing: () => {
      if (!editingEnabled) return false;
      setEditing(!editing);
      return true;
    },
    isEditingTarget: (target) => editing && target instanceof Node && editorPanel.contains(target),
  });

  const onViewportResize = (): void => {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    if (vw <= 0 || vh <= 0 || naturalW <= 0 || naturalH <= 0) return;
    if (vw === lastViewportW && vh === lastViewportH) return;
    if (isFitted || lastViewportW <= 0 || lastViewportH <= 0) {
      fitToViewport();
      stage.style.opacity = '1';
      return;
    }
    const prevW = lastViewportW;
    const prevH = lastViewportH;
    lastViewportW = vw;
    lastViewportH = vh;
    fitZoom = computeFitZoom(vw, vh);
    state.zoom = clampZoom(state.zoom);
    state.panX += (vw - prevW) / 2;
    state.panY += (vh - prevH) / 2;
    applyTransform();
  };

  const resizeObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onViewportResize) : null;
  resizeObserver?.observe(viewport);

  function showError(message: string): void {
    stage.replaceChildren();
    stage.style.transform = 'none';
    stage.style.opacity = '1';
    stage.style.width = '100%';
    stage.style.height = '100%';
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    svg = null;
    naturalW = 0;
    naturalH = 0;
    const errEl = document.createElement('div');
    errEl.className = 'cm-mermaid-canvas-error';
    errEl.setAttribute('role', 'status');
    const title = document.createElement('div');
    title.className = 'cm-mermaid-canvas-error-title';
    title.textContent = 'Can\u2019t draw this diagram';
    const detail = document.createElement('pre');
    detail.className = 'cm-mermaid-canvas-error-msg';
    detail.textContent = message;
    errEl.append(title, detail);
    stage.append(errEl);
  }

  function showDiagram(diagram: Extract<BlockRenderResult, { kind: 'svg' }>): void {
    stage.style.width = '';
    stage.style.height = '';
    stage.style.opacity = '0';
    stage.innerHTML = diagram.svg;
    svg = stage.querySelector('svg');
    if (svg && !svg.hasAttribute('aria-labelledby')) svg.setAttribute('aria-label', currentAriaLabel);
    naturalW = diagram.width;
    naturalH = diagram.height;
    if (viewport.clientWidth > 0 && viewport.clientHeight > 0) {
      fitToViewport();
      stage.style.opacity = '1';
    }
    requestAnimationFrame(() => {
      fitToViewport();
      stage.style.opacity = '1';
    });
  }

  function show(input: DiagramInput): void {
    const diagram = normalizeDiagram(input);
    lastKey = diagramKey(diagram);
    if (diagram.kind === 'error') showError(diagram.message);
    else showDiagram(diagram);
  }

  function updateSource(diagram: DiagramInput, sourceText: string, ariaLabel?: string): void {
    if (ariaLabel !== undefined) currentAriaLabel = ariaLabel;
    if (innerView && innerView.state.doc.toString() !== sourceText) {
      innerView.dispatch({
        changes: { from: 0, to: innerView.state.doc.length, insert: sourceText },
      });
    }
    const normalized = normalizeDiagram(diagram);
    const nextKey = diagramKey(normalized);
    const unchanged = sourceText === currentSource && nextKey === lastKey;
    currentSource = sourceText;
    if (unchanged) {
      if (svg && !svg.hasAttribute('aria-labelledby')) svg.setAttribute('aria-label', currentAriaLabel);
      return;
    }
    show(normalized);
  }

  show(opts.diagram);

  return {
    updateSource,
    destroy(): void {
      resizeObserver?.disconnect();
      innerView?.destroy();
      innerView = null;
    },
  };
}
