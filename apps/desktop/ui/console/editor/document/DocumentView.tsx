/**
 * The center pane for any file that is read rather than edited.
 *
 * This component owns one thing: the capability's lifetime. It opens a document
 * when the path changes, closes it when the tab goes away, and never lets two
 * capabilities exist for one pane. The viewers below it own pixels and know
 * nothing about how bytes are obtained.
 *
 * Formats with no viewer land here too. They are not an error case bolted on the
 * side, they are the same surface with different words, which is why an
 * unsupported file gets a calm sentence instead of the dead end it used to.
 */
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Database, File, FileArchive, FileText, Image as ImageGlyph, Presentation, Sheet } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  closeDocument,
  documentUrl,
  openDocument,
  openWorkspacePathExternal,
  revealWorkspacePath,
  type DocumentFormat,
  type DocumentSource,
} from '../../../shared/ipc.js';
import { DocumentMessage } from './DocumentMessage.js';
import { DocumentChrome } from './DocumentChrome.js';
import { ImageDocumentView } from './ImageDocumentView.js';

/**
 * PDF.js is around a megabyte of parser, and most sessions never open a PDF.
 * Loading it with the console would make every launch pay for a feature used
 * occasionally, so it is fetched the first time a PDF is actually opened and
 * cached by the browser from then on.
 */
const PdfDocumentView = lazy(async () => ({
  default: (await import('./PdfDocumentView.js')).PdfDocumentView,
}));
import {
  LOADING_COPY,
  noticeCopy,
  sizeLabel,
  type DocumentNoticeReason,
} from './document-messages.js';
import type { ZoomMode } from './zoom.js';

/**
 * The glyph for a document family.
 *
 * By family rather than by extension, because eight nearly identical page icons
 * carry no information. Monochrome line art, never a coloured file-type sticker:
 * at this size a coloured icon reads as decoration and the design system has no
 * token for it.
 */
function glyphFor(format: DocumentFormat): LucideIcon {
  switch (format.kind) {
    case 'pdf':
    case 'word':
    case 'legacyWord':
    case 'openDocument':
    case 'pages': return FileText;
    case 'powerpoint':
    case 'legacyPowerpoint':
    case 'keynote': return Presentation;
    case 'excel':
    case 'legacyExcel':
    case 'numbers': return Sheet;
    case 'accessDatabase': return Database;
    case 'archive': return FileArchive;
    case 'png':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'bmp':
    case 'svg':
    case 'ico':
    case 'avif':
    case 'heic':
    case 'tiff': return ImageGlyph;
    default: return File;
  }
}

type OpenState =
  | { phase: 'opening' }
  | { phase: 'open'; source: DocumentSource }
  | { phase: 'notice'; reason: DocumentNoticeReason; format: DocumentFormat };

/**
 * The size past which a text file stops being editable in the code editor.
 *
 * Mirrors `LARGE_FILE_LIMIT` in `fs.rs`. It is duplicated because a file that
 * failed to open never produced a source to carry the number, which is the one
 * case the authoritative value cannot reach.
 */
const EDITOR_TEXT_LIMIT_BYTES = 100 * 1024 * 1024;

/** An extension is enough to name a file that could not be opened at all. */
function formatFromPath(path: string): DocumentFormat {
  const extension = path.includes('.') ? (path.split('.').pop() ?? '') : '';
  return { kind: 'unknown', extension };
}

export function DocumentView({
  path,
  oversizeText = false,
}: {
  path: string;
  /**
   * The file is readable text that is simply too big for the editor.
   *
   * Without this the message would say the format is not supported, which is
   * false and unhelpful: a 200 MB log file is a perfectly ordinary format and
   * the person's actual problem is its size. The distinction cannot be made
   * from the bytes, only from why the file arrived here.
   */
  oversizeText?: boolean;
}): React.JSX.Element {
  const [state, setState] = useState<OpenState>({ phase: 'opening' });
  // Fit width is the default because it is what a person wants on opening a
  // document they have not read: the page as large as the pane allows, without
  // having to pick a number.
  const [zoomMode, setZoomMode] = useState<ZoomMode>({ kind: 'fitWidth' });
  const [resolvedScale, setResolvedScale] = useState(1);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [thumbnailsOpen, setThumbnailsOpen] = useState(false);
  const [paneWidth, setPaneWidth] = useState(0);
  const paneRef = useRef<HTMLDivElement>(null);
  // Bumped by `Try again`, which is what makes retry a genuinely new attempt
  // rather than a re-render of the same failed one.
  const [attempt, setAttempt] = useState(0);

  // Held in a ref as well as in state so cleanup can close the capability
  // without depending on the state value it captured, which may be stale.
  const openCapability = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ phase: 'opening' });
    setPageCount(null);
    setFindOpen(false);
    setZoomMode({ kind: 'fitWidth' });

    void openDocument(path).then(
      (source) => {
        if (cancelled) {
          // The pane moved on while this was in flight. Nothing else knows this
          // capability exists, so this is its only chance to be closed.
          void closeDocument(source.capabilityId);
          return;
        }
        openCapability.current = source.capabilityId;
        setState({ phase: 'open', source });
      },
      (error: unknown) => {
        if (cancelled) return;
        setState({
          phase: 'notice',
          reason: noticeReasonFor(error),
          format: formatFromPath(path),
        });
      },
    );

    return () => {
      cancelled = true;
      const capabilityId = openCapability.current;
      openCapability.current = null;
      // Released after the viewer below has unmounted and torn down its own
      // transport, because React runs child cleanup before parent cleanup.
      // Reversing that order would revoke the capability while a read was still
      // in flight.
      if (capabilityId) void closeDocument(capabilityId);
    };
  }, [path, attempt]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);

  // The pane's own width decides which controls fit, so it is measured rather
  // than inferred from the window. A split pane is narrow while the window is
  // wide, and it is the pane that has to hold the controls.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPaneWidth(entry.contentRect.width);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  const source = state.phase === 'open' ? state.source : null;
  const url = useMemo(
    () => (source ? documentUrl(source.capabilityId) : null),
    [source],
  );

  const format = state.phase === 'notice' ? state.format : (source?.format ?? formatFromPath(path));
  const name = source?.name ?? path.split('/').pop() ?? 'Document';
  const glyph = glyphFor(format);

  const zoomable = source?.viewerKind === 'pdf' || source?.viewerKind === 'image';
  const isPdf = source?.viewerKind === 'pdf';

  return (
    <div
      ref={paneRef}
      className="flex h-full flex-col"
      // Find is owned here rather than in the viewer so the shortcut works from
      // the chrome and the thumbnail rail too, not only from the page body.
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
        onOpenExternally={() => void openWorkspacePathExternal(path)}
        onShowInFolder={() => void revealWorkspacePath(path)}
      />
      <div className="min-h-0 flex-1">
        {body()}
      </div>
    </div>
  );

  function body(): React.JSX.Element {
    if (state.phase === 'opening') {
      return <DocumentMessage copy={LOADING_COPY} glyph={glyph} busy />;
    }

    if (state.phase === 'notice') {
      const copy = noticeCopy(state.reason, state.format, sizeLabel(0));
      return (
        <DocumentMessage
          copy={copy}
          glyph={glyph}
          actionLabel={copy.action === 'tryAgain' ? 'Try again' : 'Open in default app'}
          onAction={copy.action === 'tryAgain' ? reload : () => void openWorkspacePathExternal(path)}
        />
      );
    }

    const opened = state.source;
    if (!url) return <DocumentMessage copy={LOADING_COPY} glyph={glyph} busy />;

    if (opened.viewerKind === 'pdf') {
      return (
        // The fallback is the same message the viewer itself shows while
        // parsing, so fetching the viewer and using it look like one continuous
        // wait rather than two different ones.
        <Suspense fallback={<DocumentMessage copy={LOADING_COPY} glyph={glyph} busy />}>
          <PdfDocumentView
            key={opened.capabilityId}
            source={opened}
            url={url}
            zoomMode={zoomMode}
            onPageCount={setPageCount}
            onScaleChange={setResolvedScale}
            onReload={reload}
            onOpenExternally={() => void openWorkspacePathExternal(path)}
            findOpen={findOpen}
            onFindOpenChange={setFindOpen}
            showThumbnails={thumbnailsOpen && paneWidth >= 900}
          />
        </Suspense>
      );
    }

    if (opened.viewerKind === 'image') {
      return (
        <ImageDocumentView
          key={opened.capabilityId}
          source={opened}
          url={url}
          zoomMode={zoomMode}
          onScaleChange={setResolvedScale}
          onReload={reload}
        />
      );
    }

    // Two different truths reach this point and they must not be conflated.
    //
    // A file past its viewer's limit is a size problem: the format is fine and
    // the person's own application will open it. Telling them the format is
    // unsupported would send them looking for another application to convert it,
    // which they do not need.
    //
    // Everything else genuinely has no viewer here, which includes Word and
    // PowerPoint. Saying so at once beats a spinner that ends in an apology.
    const overLimit = opened.sizeLimit > 0 && opened.size > opened.sizeLimit;
    const copy = noticeCopy(
      oversizeText || overLimit ? 'tooLarge' : 'unsupportedFormat',
      opened.format,
      sizeLabel(overLimit ? opened.sizeLimit : EDITOR_TEXT_LIMIT_BYTES),
    );
    return (
      <DocumentMessage
        copy={copy}
        glyph={glyph}
        actionLabel="Open in default app"
        onAction={() => void openWorkspacePathExternal(path)}
      />
    );
  }
}

/**
 * Turns an open failure into the sentence the person should see.
 *
 * The command's own reason codes are the input, so a new failure mode in Rust
 * surfaces as a generic message rather than as a blank pane.
 */
function noticeReasonFor(error: unknown): DocumentNoticeReason {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  if (code === 'too_large') return 'tooLarge';
  if (code === 'not_a_file') return 'unsupportedFormat';
  return 'fileMissing';
}


