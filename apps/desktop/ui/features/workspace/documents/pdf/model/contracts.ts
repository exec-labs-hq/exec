import type { DocumentNoticeReason } from '../../model/messages.js';
import type { DocumentSource } from '../../../../../entities/workspace/model/documents.js';

export type PdfViewState =
  | { phase: 'loading' }
  | { phase: 'ready'; pageCount: number }
  | { phase: 'locked'; incorrect: boolean }
  | { phase: 'notice'; reason: DocumentNoticeReason };

export interface PdfPageBox {
  width: number;
  height: number;
}

export type PdfZoomMode =
  | { kind: 'fitWidth' }
  | { kind: 'fitPage' }
  | { kind: 'fixed'; scale: number };

export interface PdfDocumentViewProps {
  source: DocumentSource;
  url: string;
  zoomMode: PdfZoomMode;
  onPageCount?: (count: number) => void;
  onScaleChange?: (scale: number) => void;
  onReload: () => void;
  onOpenExternally: (() => void) | null;
  findOpen: boolean;
  onFindOpenChange: (open: boolean) => void;
  showThumbnails: boolean;
}

export interface PdfViewHandle {
  openFind: () => void;
}

export interface MutableMapRef<T> {
  current: Map<number, T>;
}
