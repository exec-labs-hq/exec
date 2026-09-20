import { useCallback, useRef } from 'react';
import { GOAL_BOARD_COLUMN_WIDTH } from '../../model/goal-board.js';

export function useGoalBoardKeyboard(): {
  boardRef: React.RefObject<HTMLDivElement | null>;
  onBoardKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
} {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const onBoardKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const board = boardRef.current;
    if (!board) return;
    const step = Math.max(GOAL_BOARD_COLUMN_WIDTH, Math.floor(board.clientWidth * 0.8));
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      board.scrollBy({ left: -step });
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      board.scrollBy({ left: step });
    } else if (event.key === 'Home') {
      event.preventDefault();
      board.scrollTo({ left: 0 });
    } else if (event.key === 'End') {
      event.preventDefault();
      board.scrollTo({ left: board.scrollWidth });
    }
  }, []);
  return { boardRef, onBoardKeyDown };
}
