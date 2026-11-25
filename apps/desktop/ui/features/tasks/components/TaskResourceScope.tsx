import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { updateCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { studioProjectClose } from '../../../platform/tauri/studio/projects.js';
import { StudioWorkspaceProvider, useStudioWorkspace, type CanvasTabChange } from '../../studio/public.js';
import type { TaskResourcePanelController } from '../runtime/useTaskResourcePanel.js';

interface TaskStudioBinding {
  readonly conversationId: string;
  readonly tabs: readonly CanvasWorkspaceTab[];
  readonly onTabChange: (change: CanvasTabChange) => void;
}

interface TaskStudioRegistry {
  readonly sync: (binding: TaskStudioBinding) => void;
  readonly release: (binding: TaskStudioBinding) => void;
}

const TaskStudioContext = createContext<TaskStudioRegistry | null>(null);

/** Releases still-active native Studio bindings before provider unmount retires JS sessions. */
function TaskStudioUnmountRelease({
  tabsRef,
}: {
  tabsRef: React.MutableRefObject<Map<string, CanvasWorkspaceTab>>;
}): null {
  const owner = useStudioWorkspace();
  useLayoutEffect(() => () => {
    for (const tab of tabsRef.current.values()) {
      const clientId = owner.lookup?.(tab)?.getSnapshot().clientId;
      if (clientId) {
        void studioProjectClose({ project_id: tab.projectId, client_id: clientId }).catch(() => undefined);
      }
    }
    tabsRef.current.clear();
  }, [owner, tabsRef]);
  return null;
}

/**
 * Account-keyed Studio owner mounted above per-bot `key` switches so switching from Bot A to Bot B
 * advances `lifetimeKey` and parks/closes active canvases cleanly instead of leaking native clients.
 */
export function TaskStudioScope({
  accountId,
  conversationId,
  children,
}: {
  accountId: string | null;
  conversationId: string | null;
  children: React.ReactNode;
}): React.JSX.Element {
  const accountKey = accountId ?? 'signed-out';
  const [tabs, setTabs] = useState<readonly CanvasWorkspaceTab[]>([]);
  const bindingRef = useRef<TaskStudioBinding | null>(null);
  const knownTabsRef = useRef(new Map<string, CanvasWorkspaceTab>());
  const registry = useMemo<TaskStudioRegistry>(() => ({
    sync: (binding) => {
      bindingRef.current = binding;
      for (const tab of binding.tabs) knownTabsRef.current.set(tab.projectId, tab);
      setTabs((prev) => (prev.length === binding.tabs.length && prev.every((item, i) => item === binding.tabs[i]) ? prev : binding.tabs));
    },
    release: (binding) => {
      if (bindingRef.current !== binding) return;
      bindingRef.current = null;
      setTabs((prev) => (prev.length === 0 ? prev : []));
    },
  }), []);
  return (
    <StudioWorkspaceProvider
      tabs={tabs}
      accountKey={accountKey}
      lifetimeKey={JSON.stringify([accountKey, conversationId])}
      onTabChange={(change) => bindingRef.current?.onTabChange(change)}
    >
      <TaskStudioUnmountRelease tabsRef={knownTabsRef} />
      <TaskStudioContext.Provider value={registry}>
        {children}
      </TaskStudioContext.Provider>
    </StudioWorkspaceProvider>
  );
}

/**
 * Binds this bot's panel entries to the hoisted account Studio owner (or a local owner in isolated mounts).
 */
export function TaskResourceScope({ controller, accountId, conversationId, onMutate, children }: {
  controller: TaskResourcePanelController;
  accountId: string | null;
  conversationId: string;
  onMutate?: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const hoisted = useContext(TaskStudioContext);
  const { entries } = controller.state;
  const tabs = useMemo(
    () => entries.flatMap((entry) => (entry.tab?.kind === 'canvas' ? [entry.tab as CanvasWorkspaceTab] : [])),
    [entries],
  );
  const latest = useRef({ controller, onMutate });
  latest.current = { controller, onMutate };
  const onTabChange = useCallback(({ tabId, ...change }: CanvasTabChange) => {
    const entry = latest.current.controller.state.entries.find((item) => item.tab?.id === tabId);
    if (entry) {
      latest.current.controller.patchTab(entry.key, (tab) =>
        updateCanvasTab({ tabs: [tab], activeId: tab.id }, tabId, change).tabs[0] ?? tab);
    }
    latest.current.onMutate?.();
  }, []);
  const localTabsRef = useRef(new Map<string, CanvasWorkspaceTab>());
  for (const tab of tabs) localTabsRef.current.set(tab.projectId, tab);

  useLayoutEffect(() => {
    if (!hoisted) return undefined;
    const binding: TaskStudioBinding = { conversationId, tabs, onTabChange };
    hoisted.sync(binding);
    return () => hoisted.release(binding);
  }, [hoisted, conversationId, tabs, onTabChange]);

  if (hoisted) return <>{children}</>;
  const accountKey = accountId ?? 'signed-out';
  return (
    <StudioWorkspaceProvider
      tabs={tabs}
      accountKey={accountKey}
      lifetimeKey={JSON.stringify([accountKey, conversationId])}
      onTabChange={onTabChange}
    >
      <TaskStudioUnmountRelease tabsRef={localTabsRef} />
      {children}
    </StudioWorkspaceProvider>
  );
}
