import { TextLayer } from 'pdfjs-dist';
import type { PDFPageProxy } from 'pdfjs-dist';
import { EMPTY_PAGE_TEXT, extractPageText, releaseCanvas, renderScale, type PageText } from '../model/lifecycle.js';
import { isCurrent, type PdfSessionState } from './session-state.js';

export async function page(state: PdfSessionState, pageNumber: number): Promise<PDFPageProxy | null> {
  if (!state.document || state.destroyed) return null;
  const existing = state.pages.get(pageNumber);
  if (existing) return existing;
  const generation = state.generation;
  const value = await state.document.getPage(pageNumber);
  if (!isCurrent(state, generation)) {
    value.cleanup();
    return null;
  }
  state.pages.set(pageNumber, value);
  return value;
}

export async function pageSize(
  state: PdfSessionState,
  pageNumber: number,
): Promise<{ width: number; height: number } | null> {
  const value = await page(state, pageNumber);
  if (!value) return null;
  const viewport = value.getViewport({ scale: 1 });
  return { width: viewport.width, height: viewport.height };
}

export function cancelRender(state: PdfSessionState, pageNumber: number): void {
  const task = state.renders.get(pageNumber);
  if (!task) return;
  task.cancel();
  state.renders.delete(pageNumber);
}

export async function render(
  state: PdfSessionState,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  zoom: number,
  generation: number,
): Promise<boolean> {
  const value = await page(state, pageNumber);
  if (!value || !isCurrent(state, generation)) return false;
  cancelRender(state, pageNumber);
  const deviceScale = renderScale(window.devicePixelRatio);
  const viewport = value.getViewport({ scale: deviceScale * zoom });
  const context = canvas.getContext('2d');
  if (!context) return false;
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.width = `${Math.floor(viewport.width / deviceScale)}px`;
  canvas.style.height = `${Math.floor(viewport.height / deviceScale)}px`;
  state.canvases.set(pageNumber, canvas);
  const task = value.render({ canvas, canvasContext: context, viewport });
  state.renders.set(pageNumber, task);
  try {
    await task.promise;
    return isCurrent(state, generation);
  } catch {
    return false;
  } finally {
    if (state.renders.get(pageNumber) === task) state.renders.delete(pageNumber);
  }
}

export async function renderThumbnail(
  state: PdfSessionState,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  width: number,
): Promise<boolean> {
  if (!state.document || state.destroyed) return false;
  const generation = state.generation;
  const value = await state.document.getPage(pageNumber);
  try {
    if (!isCurrent(state, generation)) return false;
    const base = value.getViewport({ scale: 1 });
    const viewport = value.getViewport({ scale: width / base.width });
    const context = canvas.getContext('2d');
    if (!context) return false;
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await value.render({ canvas, canvasContext: context, viewport }).promise;
    return isCurrent(state, generation);
  } catch {
    return false;
  } finally {
    value.cleanup();
  }
}

export async function renderText(
  state: PdfSessionState,
  pageNumber: number,
  container: HTMLElement,
  zoom: number,
  generation: number,
): Promise<void> {
  const value = await page(state, pageNumber);
  if (!value || !isCurrent(state, generation)) return;
  const existing = state.textLayers.get(pageNumber);
  const viewport = value.getViewport({ scale: zoom });
  container.style.setProperty('--total-scale-factor', String(zoom));
  container.style.setProperty('--scale-round-x', '1px');
  container.style.setProperty('--scale-round-y', '1px');
  if (existing) {
    existing.update({ viewport, onBefore: () => { container.textContent = ''; } });
    return;
  }
  const layer = new TextLayer({ textContentSource: value.streamTextContent(), container, viewport });
  state.textLayers.set(pageNumber, layer);
  try {
    await layer.render();
  } catch {
    return;
  }
  if (!isCurrent(state, generation)) {
    layer.cancel();
    state.textLayers.delete(pageNumber);
  }
}

export async function textOf(state: PdfSessionState, pageNumber: number): Promise<PageText> {
  const cached = state.text.get(pageNumber);
  if (cached !== undefined) return cached;
  const value = await page(state, pageNumber);
  if (!value) return EMPTY_PAGE_TEXT;
  const result = extractPageText((await value.getTextContent()).items);
  state.text.set(pageNumber, result);
  return result;
}

export function trimTo(state: PdfSessionState, keep: readonly number[]): void {
  const kept = new Set(keep);
  for (const [pageNumber, value] of state.pages) {
    if (kept.has(pageNumber)) continue;
    cancelRender(state, pageNumber);
    state.textLayers.get(pageNumber)?.cancel();
    state.textLayers.delete(pageNumber);
    value.cleanup();
    state.pages.delete(pageNumber);
  }
  for (const [pageNumber, canvas] of state.canvases) {
    if (kept.has(pageNumber)) continue;
    releaseCanvas(canvas);
    state.canvases.delete(pageNumber);
  }
}
