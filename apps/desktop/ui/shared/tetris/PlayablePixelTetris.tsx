/**
 * PlayablePixelTetris — the real, playable Tetris panel shown beside the login
 * card. Ported from the approved `exec-login-history-artwork` pack (typed for
 * this repo, logic unchanged): 10×18 board, arrow keys + space, click/touch
 * controls, line clearing, level speed-up, and stack-overflow auto-restart.
 * Presentation lives in playable-pixel-tetris.css next to this file.
 */
import { useEffect, useMemo, useReducer, useRef } from 'react';
import './playable-pixel-tetris.css';

const COLS = 10;
const ROWS = 18;

type PieceType = 'I' | 'O' | 'T' | 'L' | 'J' | 'S' | 'Z';
const TYPES: PieceType[] = ['I', 'O', 'T', 'L', 'J', 'S', 'Z'];

type Cell = readonly [number, number];
const SHAPES: Record<PieceType, Cell[][]> = {
  I: [
    [[0, 1], [1, 1], [2, 1], [3, 1]],
    [[2, 0], [2, 1], [2, 2], [2, 3]],
  ],
  O: [[[1, 0], [2, 0], [1, 1], [2, 1]]],
  T: [
    [[1, 0], [0, 1], [1, 1], [2, 1]],
    [[1, 0], [1, 1], [2, 1], [1, 2]],
    [[0, 1], [1, 1], [2, 1], [1, 2]],
    [[1, 0], [0, 1], [1, 1], [1, 2]],
  ],
  L: [
    [[2, 0], [0, 1], [1, 1], [2, 1]],
    [[1, 0], [1, 1], [1, 2], [2, 2]],
    [[0, 1], [1, 1], [2, 1], [0, 2]],
    [[0, 0], [1, 0], [1, 1], [1, 2]],
  ],
  J: [
    [[0, 0], [0, 1], [1, 1], [2, 1]],
    [[1, 0], [2, 0], [1, 1], [1, 2]],
    [[0, 1], [1, 1], [2, 1], [2, 2]],
    [[1, 0], [1, 1], [0, 2], [1, 2]],
  ],
  S: [
    [[1, 0], [2, 0], [0, 1], [1, 1]],
    [[1, 0], [1, 1], [2, 1], [2, 2]],
  ],
  Z: [
    [[0, 0], [1, 0], [1, 1], [2, 1]],
    [[2, 0], [1, 1], [2, 1], [1, 2]],
  ],
};

type Board = (PieceType | null)[][];
interface Piece {
  type: PieceType;
  rotation: number;
  x: number;
  y: number;
}
type Status = 'playing' | 'paused' | 'clearing' | 'restarting' | 'booting';
interface GameState {
  board: Board;
  active: Piece;
  next: PieceType;
  score: number;
  lines: number;
  status: Status;
  clearingRows: number[];
  session: number;
}
type Action =
  | { type: 'TICK' }
  | { type: 'MOVE'; dx: number; dy: number }
  | { type: 'ROTATE' }
  | { type: 'HARD_DROP' }
  | { type: 'TOGGLE_PAUSE' }
  | { type: 'COMMIT_CLEAR' }
  | { type: 'REQUEST_RESET' }
  | { type: 'REBOOT' }
  | { type: 'BEGIN_PLAY' };

const emptyBoard = (): Board => Array.from({ length: ROWS }, () => Array<PieceType | null>(COLS).fill(null));
const randomType = (): PieceType => TYPES[Math.floor(Math.random() * TYPES.length)]!;

function spawnPiece(type: PieceType): Piece {
  const cells = SHAPES[type][0]!;
  const width = Math.max(...cells.map(([x]) => x)) + 1;
  return { type, rotation: 0, x: Math.floor((COLS - width) / 2), y: -1 };
}

function cellsFor(piece: Piece, rotation: number = piece.rotation): Cell[] {
  return SHAPES[piece.type][rotation]!.map(([x, y]) => [piece.x + x, piece.y + y]);
}

function collides(board: Board, piece: Piece, dx = 0, dy = 0, rotation: number = piece.rotation): boolean {
  return cellsFor({ ...piece, x: piece.x + dx, y: piece.y + dy }, rotation).some(([x, y]) => {
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    return y >= 0 && board[y]![x] !== null;
  });
}

function initialState(session = 0, status: Status = 'playing'): GameState {
  return {
    board: emptyBoard(),
    active: spawnPiece(randomType()),
    next: randomType(),
    score: 0,
    lines: 0,
    status,
    clearingRows: [],
    session,
  };
}

function spawnNext(state: GameState, board: Board): GameState {
  const active = spawnPiece(state.next);
  const next = randomType();
  if (collides(board, active)) {
    return { ...state, board, active, next, status: 'restarting' };
  }
  return { ...state, board, active, next, status: 'playing' };
}

function lockPiece(state: GameState, piece: Piece = state.active): GameState {
  const board = state.board.map((row) => [...row]);
  cellsFor(piece).forEach(([x, y]) => {
    if (y >= 0 && y < ROWS) board[y]![x] = piece.type;
  });

  const clearingRows = board.reduce<number[]>((rows, row, index) => {
    if (row.every(Boolean)) rows.push(index);
    return rows;
  }, []);

  if (clearingRows.length) {
    const points = [0, 100, 300, 500, 800][clearingRows.length] ?? 1000;
    return {
      ...state,
      board,
      score: state.score + points,
      lines: state.lines + clearingRows.length,
      clearingRows,
      status: 'clearing',
    };
  }

  return spawnNext(state, board);
}

function reducer(state: GameState, action: Action): GameState {
  switch (action.type) {
    case 'TICK': {
      if (state.status !== 'playing') return state;
      if (!collides(state.board, state.active, 0, 1)) {
        return { ...state, active: { ...state.active, y: state.active.y + 1 } };
      }
      return lockPiece(state);
    }
    case 'MOVE': {
      if (state.status !== 'playing' || collides(state.board, state.active, action.dx, action.dy)) return state;
      return { ...state, active: { ...state.active, x: state.active.x + action.dx, y: state.active.y + action.dy } };
    }
    case 'ROTATE': {
      if (state.status !== 'playing') return state;
      const rotation = (state.active.rotation + 1) % SHAPES[state.active.type].length;
      for (const kick of [0, -1, 1, -2, 2]) {
        if (!collides(state.board, state.active, kick, 0, rotation)) {
          return { ...state, active: { ...state.active, x: state.active.x + kick, rotation } };
        }
      }
      return state;
    }
    case 'HARD_DROP': {
      if (state.status !== 'playing') return state;
      let distance = 0;
      while (!collides(state.board, state.active, 0, distance + 1)) distance += 1;
      const active = { ...state.active, y: state.active.y + distance };
      return lockPiece({ ...state, active, score: state.score + distance * 2 }, active);
    }
    case 'TOGGLE_PAUSE':
      if (state.status === 'playing') return { ...state, status: 'paused' };
      if (state.status === 'paused') return { ...state, status: 'playing' };
      return state;
    case 'COMMIT_CLEAR': {
      if (state.status !== 'clearing') return state;
      const kept = state.board.filter((_, index) => !state.clearingRows.includes(index));
      const fresh = Array.from({ length: ROWS - kept.length }, () => Array<PieceType | null>(COLS).fill(null));
      return spawnNext({ ...state, clearingRows: [] }, [...fresh, ...kept]);
    }
    case 'REQUEST_RESET':
      return state.status === 'restarting' ? state : { ...state, status: 'restarting' };
    case 'REBOOT':
      return initialState(state.session + 1, 'booting');
    case 'BEGIN_PLAY':
      return state.status === 'booting' ? { ...state, status: 'playing' } : state;
    default:
      return state;
  }
}

function displayCells(state: GameState): Board {
  const board = state.board.map((row) => [...row]);
  if (state.status !== 'restarting') {
    cellsFor(state.active).forEach(([x, y]) => {
      if (y >= 0 && y < ROWS && x >= 0 && x < COLS) board[y]![x] = state.active.type;
    });
  }
  return board;
}

function MiniPiece({ type }: { type: PieceType }): React.JSX.Element {
  const cells = SHAPES[type][0]!;
  const occupied = new Set(cells.map(([x, y]) => `${x}-${y}`));
  return (
    <div className="next-grid" aria-label={`Next piece: ${type}`}>
      {Array.from({ length: 16 }, (_, index) => {
        const x = index % 4;
        const y = Math.floor(index / 4);
        return <i key={index} className={occupied.has(`${x}-${y}`) ? 'is-filled' : ''} data-type={type} />;
      })}
    </div>
  );
}

export function PlayablePixelTetris({ className = '' }: { className?: string }): React.JSX.Element {
  const [state, dispatch] = useReducer(reducer, undefined, () => initialState());
  const gameRef = useRef<HTMLElement>(null);
  const board = useMemo(() => displayCells(state), [state]);
  const level = Math.floor(state.lines / 5) + 1;

  useEffect(() => {
    if (state.status !== 'playing') return undefined;
    const delay = Math.max(180, 720 - (level - 1) * 70);
    const timer = window.setInterval(() => dispatch({ type: 'TICK' }), delay);
    return () => window.clearInterval(timer);
  }, [state.status, level, state.session]);

  useEffect(() => {
    if (state.status !== 'clearing') return undefined;
    const timer = window.setTimeout(() => dispatch({ type: 'COMMIT_CLEAR' }), 190);
    return () => window.clearTimeout(timer);
  }, [state.status]);

  useEffect(() => {
    if (state.status !== 'restarting') return undefined;
    const timer = window.setTimeout(() => dispatch({ type: 'REBOOT' }), 760);
    return () => window.clearTimeout(timer);
  }, [state.status]);

  useEffect(() => {
    if (state.status !== 'booting') return undefined;
    const timer = window.setTimeout(() => dispatch({ type: 'BEGIN_PLAY' }), 360);
    return () => window.clearTimeout(timer);
  }, [state.status]);

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    const actions: Record<string, Action> = {
      ArrowLeft: { type: 'MOVE', dx: -1, dy: 0 },
      ArrowRight: { type: 'MOVE', dx: 1, dy: 0 },
      ArrowDown: { type: 'MOVE', dx: 0, dy: 1 },
      ArrowUp: { type: 'ROTATE' },
      ' ': { type: 'HARD_DROP' },
      p: { type: 'TOGGLE_PAUSE' },
      P: { type: 'TOGGLE_PAUSE' },
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    dispatch(action);
  };

  const control = (action: Action): void => {
    gameRef.current?.focus();
    dispatch(action);
  };

  return (
    <section
      ref={gameRef}
      className={`pixel-tetris status-${state.status} ${className}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerDown={() => gameRef.current?.focus()}
      aria-label="Playable pixel Tetris game. Use arrow keys to move and rotate, and space to drop."
    >
      <div className="tetris-paper-grid" aria-hidden="true" />

      <header className="tetris-toolbar">
        <div className="tetris-wordmark">PIXEL / STACK</div>
        <div className="toolbar-actions">
          <button type="button" aria-label={state.status === 'paused' ? 'Resume' : 'Pause'} onClick={() => dispatch({ type: 'TOGGLE_PAUSE' })}>
            {state.status === 'paused' ? '▶ resume' : '⏸ pause'}
          </button>
          <button type="button" aria-label="Reset" onClick={() => dispatch({ type: 'REQUEST_RESET' })}>↺ reset</button>
        </div>
      </header>

      <div className="tetris-layout">
        <div className="playfield-column">
          <div className="playfield-label">
            <span>10 × 18</span>
            <span>{state.status === 'paused' ? 'PAUSED' : 'ARROWS TO PLAY'}</span>
          </div>
          <div className="tetris-board" key={state.session}>
            <div className="tetris-grid">
              {board.flatMap((row, y) =>
                row.map((type, x) => (
                  <i
                    key={`${x}-${y}`}
                    className={`tetris-cell ${type ? 'is-filled' : ''} ${state.clearingRows.includes(y) ? 'is-clearing' : ''}`}
                    data-type={type || undefined}
                  />
                )),
              )}
            </div>
            {state.status === 'paused' && <div className="game-overlay">PAUSED</div>}
            {state.status === 'restarting' && (
              <div className="game-overlay restart-overlay">
                <span>STACK OVERFLOW</span>
                <small>FADING / RESTARTING</small>
              </div>
            )}
          </div>
        </div>

        <aside className="tetris-sidebar">
          <div className="stat-block next-block">
            <span>NEXT</span>
            <MiniPiece type={state.next} />
          </div>
          <div className="stat-block">
            <span>SCORE</span>
            <strong>{String(state.score).padStart(6, '0')}</strong>
          </div>
          <div className="stat-pair">
            <div className="stat-block"><span>LINES</span><strong>{String(state.lines).padStart(2, '0')}</strong></div>
            <div className="stat-block"><span>LEVEL</span><strong>{String(level).padStart(2, '0')}</strong></div>
          </div>
          <div className="key-guide">
            <span><kbd>←</kbd><kbd>→</kbd> MOVE</span>
            <span><kbd>↑</kbd> ROTATE</span>
            <span><kbd>↓</kbd> SOFT DROP</span>
            <span><kbd>SPACE</kbd> DROP</span>
          </div>
        </aside>
      </div>

      <div className="touch-controls" aria-label="Tetris controls">
        <button type="button" aria-label="Move left" onClick={() => control({ type: 'MOVE', dx: -1, dy: 0 })}>←</button>
        <button type="button" aria-label="Rotate" onClick={() => control({ type: 'ROTATE' })}>↻</button>
        <button type="button" aria-label="Move right" onClick={() => control({ type: 'MOVE', dx: 1, dy: 0 })}>→</button>
        <button type="button" aria-label="Move down" onClick={() => control({ type: 'MOVE', dx: 0, dy: 1 })}>↓</button>
        <button type="button" className="drop-control" aria-label="Hard drop" onClick={() => control({ type: 'HARD_DROP' })}>DROP</button>
      </div>
    </section>
  );
}
