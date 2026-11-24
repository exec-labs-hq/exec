/**
 * Final owner of a read-only document pane and its opaque native capability.
 * Pixel viewers receive a source descriptor only, never a workspace path.
 */
import { useEffect, useMemo, useState } from 'react';

import { showErrorToast } from '../../../../components/toast.js';
import { documentUrl } from '../../../../platform/tauri/documents.js';
import { openWorkspacePathExternal, revealWorkspacePath } from '../../../../platform/tauri/files/system.js';
import type { PdfZoomMode } from '../pdf/model/contracts.js';
import { DocumentBody } from './components/DocumentBody.js';
import { DocumentChrome } from './components/DocumentChrome.js';
import { useDocumentCapability } from './hooks/useDocumentCapability.js';
import { useDocumentPaneWidth } from './hooks/useDocumentPaneWidth.js';
import type { DocumentViewProps } from './model/contracts.js';
import { formatFromPath } from './model/format.js';

export function DocumentView({ path, personal, displayName, oversizeText = false }: DocumentViewProps): React.JSX.Element {
  const { state, reload } = useDocumentCapability(path, personal);
  const { paneRef, paneWidth } = useDocumentPaneWidth();
  const [zoomMode, setZoomMode] = useState<PdfZoomMode>({ kind: 'fitWidth' });
  const [resolvedScale, setResolvedScale] = useState(1);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [thumbnailsOpen, setThumbnailsOpen] = useState(false);

  // A new path or explicit retry must not carry page, find, or fit state from
  // the previous capability into the new viewer.
  useEffect(() => {
    if (state.phase !== 'opening') return;
    setPageCount(null);
    setFindOpen(false);
    setZoomMode({ kind: 'fitWidth' });
  }, [state]);

  const source = state.phase === 'open' ? state.source : null;
  const url = useMemo(() => source ? documentUrl(source.capabilityId) : null, [source]);
  const format = state.phase === 'notice' ? state.format : (source?.format ?? formatFromPath(path));
  const name = source?.name ?? displayName ?? path.split('/').pop() ?? 'Document';
  const external = personal ? null : {
    open: () => void openWorkspacePathExternal(path).catch(() => {
      showErrorToast("Couldn't open document in default app. Try again.", 'doc:open-external');
    }),
    reveal: () => void revealWorkspacePath(path).catch(() => {
      showErrorToast("Couldn't reveal document in Finder. Try again.", 'doc:reveal');
    }),
  };
  const zoomable = source?.viewerKind === 'pdf' || source?.viewerKind === 'image';
  const isPdf = source?.viewerKind === 'pdf';

  return (
    <div
      ref={paneRef}
      className="flex h-full flex-col"
      onKeyDown={(event) => {
        if (isPdf && event.key === 'f' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          setFindOpen(true);
        }
      }}
    >
      <DocumentChrome
        name={name}
        pageCount={pageCount}
        zoomMode={zoomable ? zoomMode : null}
        resolvedScale={resolvedScale}
        onZoomModeChange={setZoomMode}
        paneWidth={paneWidth}
        thumbnailsOpen={thumbnailsOpen}
        onToggleThumbnails={isPdf ? () => setThumbnailsOpen((value) => !value) : null}
        onOpenFind={isPdf ? () => setFindOpen(true) : null}
        onOpenExternally={external?.open ?? null}
        onShowInFolder={external?.reveal ?? null}
      />
      <div className="min-h-0 flex-1">
        <DocumentBody
          state={state}
          onOpenExternally={external?.open ?? null}
          oversizeText={oversizeText}
          format={format}
          url={url}
          zoomMode={zoomMode}
          onPageCount={setPageCount}
          onScaleChange={setResolvedScale}
          onReload={reload}
          findOpen={findOpen}
          onFindOpenChange={setFindOpen}
          showThumbnails={thumbnailsOpen && paneWidth >= 900}
        />
      </div>
    </div>
  );
}
