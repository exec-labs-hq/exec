import { useContext, useEffect, useReducer, useSyncExternalStore } from 'react';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { StudioProjectView } from '../../model/project-view.js';
import type { StudioSession } from '../../runtime/project-session.js';
import { StudioWorkspaceContext } from '../../runtime/workspace-context.js';

const noSubscription = () => () => {};
const noView = (): StudioProjectView | null => null;

export interface CanvasComposerSession {
  lifetimeKey: string;
  session: StudioSession | null;
  view: StudioProjectView | null;
}

/**
 * Read-only access to the live session of a tab, for the composer. It never admits or creates one: a tab
 * with no live session, or a retired lifetime, is simply absent. Without a provider it is inert.
 */
export function useCanvasComposerSession(tab: CanvasWorkspaceTab | null): CanvasComposerSession {
  const owner = useContext(StudioWorkspaceContext);
  // Any owner change (entry added, closed, retired, new lifetime) re-reads the live lookup below.
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => owner?.subscribe(refresh), [owner]);
  const lifetimeKey = owner?.getSnapshot().lifetimeKey ?? '';
  const session = owner && tab ? owner.lookup(tab) : null;
  const view = useSyncExternalStore(
    session ? session.subscribe : noSubscription,
    session ? session.getSnapshot : noView,
  );
  return { lifetimeKey, session, view };
}
