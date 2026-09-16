import { useEffect, useRef, useState } from 'react';

import { isCorrupt, passwordOutcome } from '../model/errors.js';
import { PdfSession } from '../runtime/PdfSession.js';
import { DocumentChangedError, openPdf } from '../runtime/openPdf.js';
import type { MutableMapRef, PdfPageBox, PdfViewState } from '../model/contracts.js';

/** Owns one PDF.js task and document until its capability or password attempt changes. */
export function usePdfDocumentSession({
  holderRefs,
  onPageCount,
  sourceSize,
  url,
}: {
  holderRefs: MutableMapRef<HTMLElement>;
  onPageCount?: (count: number) => void;
  sourceSize: number;
  url: string;
}) {
  const [state, setState] = useState<PdfViewState>({ phase: 'loading' });
  const [pageBox, setPageBox] = useState<PdfPageBox | null>(null);
  const [pageSizes, setPageSizes] = useState<Map<number, PdfPageBox>>(new Map());
  const [password, setPassword] = useState<string | undefined>(undefined);
  const sessionRef = useRef<PdfSession | null>(null);
  const canvasRefs = useRef(new Map<number, HTMLCanvasElement>());
  const textRefs = useRef(new Map<number, HTMLDivElement>());

  useEffect(() => {
    const session = new PdfSession();
    sessionRef.current = session;
    setState({ phase: 'loading' });
    setPageBox(null);
    setPageSizes(new Map());
    const generation = session.current;
    const loadingTask = openPdf(url, {
      password,
      size: sourceSize,
      onTransportError: (error) => {
        if (!session.isCurrent(generation)) return;
        setState({
          phase: 'notice',
          reason: error instanceof DocumentChangedError ? 'fileChanged' : 'loadFailed',
        });
      },
    });
    session.adoptTask(loadingTask);
    loadingTask.promise.then(
      async (document) => {
        if (!session.isCurrent(generation)) {
          void session.discardTask(loadingTask);
          return;
        }
        session.adoptDocument(document);
        const first = await session.page(1);
        const viewport = first?.getViewport({ scale: 1 });
        if (!session.isCurrent(generation)) return;
        if (viewport) {
          const box = { width: viewport.width, height: viewport.height };
          setPageBox(box);
          setPageSizes(new Map([[1, box]]));
        }
        setState({ phase: 'ready', pageCount: document.numPages });
        onPageCount?.(document.numPages);
      },
      (error: unknown) => {
        void session.discardTask(loadingTask);
        if (!session.isCurrent(generation)) return;
        const locked = passwordOutcome(error);
        if (locked) {
          setState({ phase: 'locked', incorrect: locked === 'incorrect' });
          return;
        }
        setState({ phase: 'notice', reason: isCorrupt(error) ? 'corrupt' : 'loadFailed' });
      },
    );

    return () => {
      sessionRef.current = null;
      canvasRefs.current.clear();
      textRefs.current.clear();
      holderRefs.current.clear();
      void session.destroy();
    };
    // `onPageCount` is a notification. Its identity must not reopen a document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, password, sourceSize]);

  return { canvasRefs, pageBox, pageSizes, password, sessionRef, setPageSizes, setPassword, state, textRefs };
}
