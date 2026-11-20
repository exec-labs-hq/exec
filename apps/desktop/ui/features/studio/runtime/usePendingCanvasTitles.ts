import { useContext, useSyncExternalStore } from 'react';
import { StudioWorkspaceContext } from './workspace-context.js';

const empty: ReadonlyMap<string, { title: string }> = new Map();
const noSnapshot = () => empty;
const noSubscription = () => () => {};

/** Display-only titles pending a Studio edit. Durable tab state receives confirmed titles only. */
export function usePendingCanvasTitles() {
  const titles = useContext(StudioWorkspaceContext)?.titles;
  return useSyncExternalStore(titles?.subscribe ?? noSubscription, titles?.getSnapshot ?? noSnapshot);
}
