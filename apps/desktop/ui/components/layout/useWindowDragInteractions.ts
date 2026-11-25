import { useCallback, type MouseEvent } from 'react';
import { startWindowDragging, toggleWindowMaximize } from '../../platform/tauri/window.js';

export const WINDOW_DRAG_INTERACTIVE_SELECTOR = [
  'button',
  'a',
  'input',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="tab"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="menuitem"]',
  '[contenteditable="true"]',
  '[data-no-drag]',
].join(', ');

export function isWindowDragInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(WINDOW_DRAG_INTERACTIVE_SELECTOR) !== null;
}

/** Supplies native drag and double-click maximize actions for top chrome strips. */
export function useWindowDragInteractions(): {
  handleDoubleClick: (event: MouseEvent<HTMLElement>) => void;
  handleMouseDown: (event: MouseEvent<HTMLElement>) => void;
} {
  const handleMouseDown = useCallback((event: MouseEvent<HTMLElement>): void => {
    if (event.button !== 0 || isWindowDragInteractiveTarget(event.target)) return;
    if (event.detail === 2) {
      void toggleWindowMaximize();
    } else {
      void startWindowDragging();
    }
  }, []);

  const handleDoubleClick = useCallback((event: MouseEvent<HTMLElement>): void => {
    if (event.button !== 0 || isWindowDragInteractiveTarget(event.target)) return;
    void toggleWindowMaximize();
  }, []);

  return { handleDoubleClick, handleMouseDown };
}
