import { useWindowDragInteractions } from '../../../components/layout/useWindowDragInteractions.js';

/** Supplies native drag and maximize actions for the Console title bar. */
export function useTitleBarInteractions(): {
  handleTitleBarDoubleClick: (event: React.MouseEvent<HTMLElement>) => void;
  handleTitleBarMouseDown: (event: React.MouseEvent<HTMLElement>) => void;
} {
  const { handleDoubleClick, handleMouseDown } = useWindowDragInteractions();
  return {
    handleTitleBarDoubleClick: handleDoubleClick,
    handleTitleBarMouseDown: handleMouseDown,
  };
}
