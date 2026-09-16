import type { TextLayer } from 'pdfjs-dist';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist';
import type { PageText } from '../model/lifecycle.js';

export interface PdfSessionState {
  generation: number;
  loadingTask: PDFDocumentLoadingTask | null;
  document: PDFDocumentProxy | null;
  pages: Map<number, PDFPageProxy>;
  renders: Map<number, RenderTask>;
  canvases: Map<number, HTMLCanvasElement>;
  textLayers: Map<number, TextLayer>;
  text: Map<number, PageText>;
  destroyed: boolean;
}

export function createSessionState(): PdfSessionState {
  return {
    generation: 0,
    loadingTask: null,
    document: null,
    pages: new Map(),
    renders: new Map(),
    canvases: new Map(),
    textLayers: new Map(),
    text: new Map(),
    destroyed: false,
  };
}

export function isCurrent(state: PdfSessionState, generation: number): boolean {
  return !state.destroyed && generation === state.generation;
}
