import { useCallback } from 'react';

import { startWindowDragging, toggleWindowMaximize } from '../../../platform/tauri/window.js';

/** Supplies native drag and maximize actions for the Console title bar. */
export function useTitleBarInteractions(): {
  handleTitleBarDoubleClick: (event: React.MouseEvent<HTMLElement>) => void;
  handleTitleBarMouseDown: (event: React.MouseEvent<HTMLElement>) => void;
} {
  const handleTitleBarMouseDown = useCallback((event: React.MouseEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, [role="button"], [data-no-drag]')) {
      return;
    }
    if (event.detail === 2) {
      void toggleWindowMaximize();
    } else {
      void startWindowDragging();
    }
  }, []);

  const handleTitleBarDoubleClick = useCallback((event: React.MouseEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, [role="button"], [data-no-drag]')) {
      return;
    }
    void toggleWindowMaximize();
  }, []);

  return { handleTitleBarDoubleClick, handleTitleBarMouseDown };
}
