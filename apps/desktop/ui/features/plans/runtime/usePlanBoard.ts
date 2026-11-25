import { useCallback, useEffect, useRef, useState } from 'react';

import { on } from '../../../platform/tauri/events.js';
import { planBoardList } from '../api/plans.js';
import { planLaneTitle, type PlanBoardItem } from '../model/plan-board.js';

export type PlanBoardStatus = 'idle' | 'loading' | 'ready' | 'error';

/** Plan files change on disk with no event, so the board re-reads on a timer. */
export const PLAN_POLL_MS = 5000;

export interface PlanBoardState {
  items: readonly PlanBoardItem[];
  projectName: string;
  truncated: boolean;
  status: PlanBoardStatus;
  /** A polite live-region sentence when a card changed lane, else null. */
  announcement: string | null;
  refresh: () => Promise<void>;
}

/**
 * Loads the plan board for one project and keeps it fresh.
 *
 * At most one request is in flight. A trigger that arrives meanwhile runs once
 * more afterwards, and a response for a project the person already left is
 * dropped. Polling pauses while the page is hidden.
 */
export function usePlanBoard(repositoryId: string | null): PlanBoardState {
  const [items, setItems] = useState<readonly PlanBoardItem[]>([]);
  const [projectName, setProjectName] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [status, setStatus] = useState<PlanBoardStatus>('idle');
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const itemsRef = useRef<readonly PlanBoardItem[]>([]);
  // The last board as JSON. An identical poll keeps the same objects, so the
  // cards do not re-render every few seconds.
  const lastBoard = useRef('');
  const token = useRef(0);
  const inFlight = useRef(false);
  const rerun = useRef(false);

  const load = useCallback(async (): Promise<void> => {
    if (repositoryId === null) return;
    if (inFlight.current) {
      rerun.current = true;
      return;
    }
    const mine = token.current;
    inFlight.current = true;
    // Keep the error visible while subsequent attempts to load the board run.
    if (lastBoard.current === '') setStatus((current) => current === 'idle' ? 'loading' : current);
    try {
      const board = await planBoardList(repositoryId);
      if (mine !== token.current) return;
      const json = JSON.stringify(board);
      if (json === lastBoard.current) {
        setStatus('ready');
        return;
      }
      lastBoard.current = json;
      setAnnouncement(laneMoveAnnouncement(itemsRef.current, board.items));
      itemsRef.current = board.items;
      setItems(board.items);
      setProjectName(board.projectName);
      setTruncated(board.truncated);
      setStatus('ready');
    } catch {
      if (mine === token.current) setStatus('error');
    } finally {
      if (mine === token.current) {
        inFlight.current = false;
        if (rerun.current) {
          rerun.current = false;
          void load();
        }
      }
    }
  }, [repositoryId]);

  useEffect(() => {
    const epoch = token.current;
    inFlight.current = false;
    rerun.current = false;
    itemsRef.current = [];
    lastBoard.current = '';
    setItems([]);
    setProjectName('');
    setTruncated(false);
    setAnnouncement(null);
    setStatus('idle');
    if (repositoryId === null) return;

    void load();
    const refreshCurrent = () => {
      if (token.current === epoch) void load();
    };
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') refreshCurrent();
    };
    const timer = setInterval(refreshIfVisible, PLAN_POLL_MS);
    document.addEventListener('visibilitychange', refreshIfVisible);
    const listener = on('exec://loop-run-changed', refreshCurrent);
    return () => {
      token.current += 1;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIfVisible);
      void listener.then((off) => off()).catch(() => undefined);
    };
  }, [load, repositoryId]);

  return { items, projectName, truncated, status, announcement, refresh: load };
}

function laneMoveAnnouncement(current: readonly PlanBoardItem[], next: readonly PlanBoardItem[]): string | null {
  const previous = new Map(current.map((item) => [item.folder, item.lane]));
  const moved = next.filter((item) => {
    const lane = previous.get(item.folder);
    return lane !== undefined && lane !== item.lane;
  });
  if (moved.length === 0) return null;
  const sentences = moved.slice(0, 3).map((item) => `${item.id} moved to ${planLaneTitle(item.lane)}.`);
  if (moved.length > sentences.length) sentences.push(`${moved.length - sentences.length} more plans moved.`);
  return sentences.join(' ');
}
