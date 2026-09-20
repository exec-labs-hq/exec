import { useCallback, useEffect, useRef, useState } from 'react';
import { on } from '../../../platform/tauri/events.js';
import { goalBoardList } from '../api/board.js';
import { teamGoalBoardList } from '../api/team-board.js';
import {
  GOAL_BOARD_COLUMNS,
  type DisplayGoalBoardItem,
  type GoalLane,
} from '../model/goal-board.js';

export type GoalBoardStatus = 'idle' | 'loading' | 'ready' | 'error';

export type GoalBoardScope = 'mine' | 'team';

export function useGoalBoard(
  repositoryId: string | null,
  options: {
    scope?: GoalBoardScope;
    organizationId?: string | null;
    currentUserId?: string | null;
  } = {},
): {
  items: readonly DisplayGoalBoardItem[];
  status: GoalBoardStatus;
  hasMore: boolean;
  loadingMore: boolean;
  laneAnnouncement: string | null;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
} {
  const scope = options.scope ?? 'mine';
  const organizationId = options.organizationId ?? null;
  const currentUserId = options.currentUserId ?? null;
  const [items, setItems] = useState<DisplayGoalBoardItem[]>([]);
  const [status, setStatus] = useState<GoalBoardStatus>('idle');
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [laneAnnouncement, setLaneAnnouncement] = useState<string | null>(null);
  const queryRef = useRef({ repositoryId, scope, organizationId, currentUserId });
  const requestToken = useRef(0);
  const itemsRef = useRef<DisplayGoalBoardItem[]>([]);
  const cursorRef = useRef<string | null>(null);
  const loadingMoreRef = useRef(false);
  queryRef.current = { repositoryId, scope, organizationId, currentUserId };

  const canLoad = scope === 'team' ? organizationId !== null : repositoryId !== null;
  const requestPage = useCallback(async (cursor?: string) => {
    if (scope === 'team') {
      const page = await teamGoalBoardList(organizationId!, cursor);
      return {
        ...page,
        items: page.items.filter((item) => item.isLocal !== false || item.goal.userId !== currentUserId),
      };
    }
    return goalBoardList(repositoryId!, cursor);
  }, [currentUserId, organizationId, repositoryId, scope]);

  const refresh = useCallback(async (): Promise<void> => {
    if (!canLoad) return;
    const token = ++requestToken.current;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setStatus(itemsRef.current.length > 0 ? 'ready' : 'loading');
    try {
      const result = await requestPage();
      if (token !== requestToken.current || queryRef.current.scope !== scope || queryRef.current.repositoryId !== repositoryId || queryRef.current.organizationId !== organizationId) return;
      const announcement = laneMoveAnnouncement(itemsRef.current, result.items);
      itemsRef.current = result.items;
      cursorRef.current = result.nextCursor;
      setItems(result.items);
      setHasMore(result.nextCursor !== null);
      setLaneAnnouncement(announcement);
      setStatus('ready');
    } catch {
      if (token !== requestToken.current || queryRef.current.scope !== scope || queryRef.current.repositoryId !== repositoryId || queryRef.current.organizationId !== organizationId) return;
      setStatus('error');
    }
  }, [canLoad, organizationId, repositoryId, requestPage, scope]);

  const loadMore = useCallback(async (): Promise<void> => {
    const cursor = cursorRef.current;
    if (!canLoad || !cursor || loadingMoreRef.current) return;
    const token = requestToken.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const result = await requestPage(cursor);
      if (token !== requestToken.current || queryRef.current.scope !== scope || queryRef.current.repositoryId !== repositoryId || queryRef.current.organizationId !== organizationId) return;
      const nextItems = appendGoalPage(itemsRef.current, result.items);
      itemsRef.current = nextItems;
      cursorRef.current = result.nextCursor;
      setItems(nextItems);
      setHasMore(result.nextCursor !== null);
      setStatus('ready');
    } catch {
      if (token !== requestToken.current || queryRef.current.scope !== scope || queryRef.current.repositoryId !== repositoryId || queryRef.current.organizationId !== organizationId) return;
      setStatus('error');
    } finally {
      if (token === requestToken.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [canLoad, organizationId, repositoryId, requestPage, scope]);

  useEffect(() => {
    requestToken.current += 1;
    if (!canLoad) {
      itemsRef.current = [];
      cursorRef.current = null;
      loadingMoreRef.current = false;
      setItems([]);
      setStatus('idle');
      setHasMore(false);
      setLoadingMore(false);
      setLaneAnnouncement(null);
      return;
    }
    itemsRef.current = [];
    cursorRef.current = null;
    loadingMoreRef.current = false;
    setItems([]);
    setHasMore(false);
    setLoadingMore(false);
    setLaneAnnouncement(null);
    void refresh();
    const listener = scope === 'mine'
      ? on('exec://goal-run-changed', () => void refresh())
      : Promise.resolve(() => undefined);
    return () => {
      void listener.then((off) => off());
    };
  }, [canLoad, refresh, scope]);

  return { items, status, hasMore, loadingMore, laneAnnouncement, refresh, loadMore };
}

function appendGoalPage(
  current: readonly DisplayGoalBoardItem[],
  next: readonly DisplayGoalBoardItem[],
): DisplayGoalBoardItem[] {
  const combined = [...current];
  const indexByGoal = new Map(combined.map((item, index) => [item.goal.id, index]));
  for (const item of next) {
    const currentIndex = indexByGoal.get(item.goal.id);
    if (currentIndex === undefined) {
      indexByGoal.set(item.goal.id, combined.length);
      combined.push(item);
    } else {
      combined[currentIndex] = item;
    }
  }
  return combined;
}

function laneMoveAnnouncement(
  current: readonly DisplayGoalBoardItem[],
  next: readonly DisplayGoalBoardItem[],
): string | null {
  const previousLanes = new Map(current.map((item) => [item.goal.id, item.lane]));
  const moved = next.filter((item) => {
    const previousLane = previousLanes.get(item.goal.id);
    return previousLane !== undefined && previousLane !== item.lane;
  });
  if (moved.length === 0) return null;
  const sentences = moved.slice(0, 3).map((item) => `${item.goal.key} moved to ${laneTitle(item.lane)}.`);
  if (moved.length > sentences.length) sentences.push(`${moved.length - sentences.length} more goals moved.`);
  return sentences.join(' ');
}

function laneTitle(lane: GoalLane): string {
  return GOAL_BOARD_COLUMNS.find((column) => column.id === lane)?.title ?? lane;
}
