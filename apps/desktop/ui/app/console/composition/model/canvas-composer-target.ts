import type { ComposerOperationStatus } from '../../../../features/conversations/public.js';

/** Scoped runs retain their status; an idle dock prefers the document status. Canvas focus only supplies chat context. */
export function selectOperationStatus({ canvas, document, canvasRunning, documentRunning }: {
  canvas: ComposerOperationStatus | null;
  document: ComposerOperationStatus | null;
  canvasRunning: boolean;
  documentRunning: boolean;
}): ComposerOperationStatus | null {
  if (canvasRunning && canvas) return canvas;
  if (documentRunning && document) return document;
  return document ?? canvas;
}
