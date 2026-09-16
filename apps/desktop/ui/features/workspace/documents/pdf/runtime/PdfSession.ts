import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import { releaseCanvas } from '../model/lifecycle.js';
import {
  cancelRender,
  page,
  pageSize,
  render,
  renderText,
  renderThumbnail,
  textOf,
  trimTo,
} from './session-pages.js';
import { createSessionState, isCurrent } from './session-state.js';

/** Owns one PDF.js document, its worker, and all page-level resources. */
export class PdfSession {
  private readonly state = createSessionState();

  invalidate(): number {
    this.state.generation += 1;
    return this.state.generation;
  }

  get current(): number {
    return this.state.generation;
  }

  isCurrent(generation: number): boolean {
    return isCurrent(this.state, generation);
  }

  adoptTask(loadingTask: PDFDocumentLoadingTask): void {
    if (this.state.destroyed) {
      void loadingTask.destroy();
      return;
    }
    this.state.loadingTask = loadingTask;
  }

  adoptDocument(document: PDFDocumentProxy): void {
    if (!this.state.destroyed) this.state.document = document;
  }

  async discardTask(loadingTask: PDFDocumentLoadingTask): Promise<void> {
    if (this.state.loadingTask === loadingTask) this.state.loadingTask = null;
    await loadingTask.destroy().catch(() => undefined);
  }

  get pageCount(): number {
    return this.state.document?.numPages ?? 0;
  }

  pageSize(pageNumber: number): Promise<{ width: number; height: number } | null> {
    return pageSize(this.state, pageNumber);
  }

  page(pageNumber: number) {
    return page(this.state, pageNumber);
  }

  render(pageNumber: number, canvas: HTMLCanvasElement, zoom: number, generation: number): Promise<boolean> {
    return render(this.state, pageNumber, canvas, zoom, generation);
  }

  renderThumbnail(pageNumber: number, canvas: HTMLCanvasElement, width: number): Promise<boolean> {
    return renderThumbnail(this.state, pageNumber, canvas, width);
  }

  cancelRender(pageNumber: number): void {
    cancelRender(this.state, pageNumber);
  }

  renderText(pageNumber: number, container: HTMLElement, zoom: number, generation: number): Promise<void> {
    return renderText(this.state, pageNumber, container, zoom, generation);
  }

  textOf(pageNumber: number) {
    return textOf(this.state, pageNumber);
  }

  textDivsOf(pageNumber: number): HTMLElement[] | null {
    const layer = this.state.textLayers.get(pageNumber);
    return layer ? (layer.textDivs as HTMLElement[]) : null;
  }

  trimTo(keep: readonly number[]): void {
    trimTo(this.state, keep);
  }

  async destroy(): Promise<void> {
    if (this.state.destroyed) return;
    this.state.destroyed = true;
    this.state.generation += 1;
    for (const task of this.state.renders.values()) task.cancel();
    this.state.renders.clear();
    for (const layer of this.state.textLayers.values()) layer.cancel();
    this.state.textLayers.clear();
    this.state.text.clear();
    for (const value of this.state.pages.values()) value.cleanup();
    this.state.pages.clear();
    for (const canvas of this.state.canvases.values()) releaseCanvas(canvas);
    this.state.canvases.clear();
    try {
      await this.state.document?.cleanup();
    } catch {
      // A failed open can already have dropped document-level caches.
    }
    this.state.document = null;
    try {
      await this.state.loadingTask?.destroy();
    } catch {
      // A failed task may already have stopped its worker.
    }
    this.state.loadingTask = null;
  }
}
