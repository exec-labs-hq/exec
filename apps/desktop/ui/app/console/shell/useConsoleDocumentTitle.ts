import { useEffect } from 'react';

/** Reflects the active workspace file in the native window title. */
export function useConsoleDocumentTitle(topBarFileName: string | null): void {
  useEffect(() => {
    document.title = topBarFileName ? `${topBarFileName} - Exec` : 'Exec';
  }, [topBarFileName]);
}
