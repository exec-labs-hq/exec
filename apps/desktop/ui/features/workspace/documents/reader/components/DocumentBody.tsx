import { lazy, Suspense } from 'react';

import type { DocumentFormat } from '../../../../../entities/workspace/model/documents.js';
import { openWorkspacePathExternal } from '../../../../../platform/tauri/files/system.js';
import { LOADING_COPY, noticeCopy, sizeLabel } from '../../model/messages.js';
import { DocumentMessage } from '../../pdf/components/DocumentMessage.js';
import type { PdfZoomMode } from '../../pdf/model/contracts.js';
import type { DocumentOpenState } from '../model/contracts.js';
import { EDITOR_TEXT_LIMIT_BYTES, glyphFor } from '../model/format.js';
import { ImageDocumentView } from './ImageDocumentView.js';

/** Defers the PDF parser until a PDF is actually opened. */
const PdfDocumentView = lazy(async () => ({
  default: (await import('../../pdf/PdfDocumentView.js')).PdfDocumentView,
}));

interface DocumentBodyProps {
  state: DocumentOpenState;
  path: string;
  oversizeText: boolean;
  format: DocumentFormat;
  url: string | null;
  zoomMode: PdfZoomMode;
  onPageCount: (count: number | null) => void;
  onScaleChange: (scale: number) => void;
  onReload: () => void;
  findOpen: boolean;
  onFindOpenChange: (open: boolean) => void;
  showThumbnails: boolean;
}

/** Selects a final viewer or the precise calm notice for its open state. */
export function DocumentBody({
  state,
  path,
  oversizeText,
  format,
  url,
  zoomMode,
  onPageCount,
  onScaleChange,
  onReload,
  findOpen,
  onFindOpenChange,
  showThumbnails,
}: DocumentBodyProps): React.JSX.Element {
  const glyph = glyphFor(format);
  if (state.phase === 'opening') return <DocumentMessage copy={LOADING_COPY} glyph={glyph} busy />;
  if (state.phase === 'notice') {
    const copy = noticeCopy(state.reason, state.format, sizeLabel(0));
    return (
      <DocumentMessage
        copy={copy}
        glyph={glyph}
        actionLabel={copy.action === 'tryAgain' ? 'Try again' : 'Open in default app'}
        onAction={copy.action === 'tryAgain' ? onReload : () => void openWorkspacePathExternal(path)}
      />
    );
  }

  const opened = state.source;
  if (!url) return <DocumentMessage copy={LOADING_COPY} glyph={glyph} busy />;
  if (opened.viewerKind === 'pdf') {
    return (
      <Suspense fallback={<DocumentMessage copy={LOADING_COPY} glyph={glyph} busy />}>
        <PdfDocumentView
          key={opened.capabilityId}
          source={opened}
          url={url}
          zoomMode={zoomMode}
          onPageCount={onPageCount}
          onScaleChange={onScaleChange}
          onReload={onReload}
          onOpenExternally={() => void openWorkspacePathExternal(path)}
          findOpen={findOpen}
          onFindOpenChange={onFindOpenChange}
          showThumbnails={showThumbnails}
        />
      </Suspense>
    );
  }
  if (opened.viewerKind === 'image') {
    return <ImageDocumentView key={opened.capabilityId} source={opened} url={url} zoomMode={zoomMode} onScaleChange={onScaleChange} onReload={onReload} />;
  }

  const overLimit = opened.sizeLimit > 0 && opened.size > opened.sizeLimit;
  const copy = noticeCopy(
    oversizeText || overLimit ? 'tooLarge' : 'unsupportedFormat',
    opened.format,
    sizeLabel(overLimit ? opened.sizeLimit : EDITOR_TEXT_LIMIT_BYTES),
  );
  return <DocumentMessage copy={copy} glyph={glyph} actionLabel="Open in default app" onAction={() => void openWorkspacePathExternal(path)} />;
}
