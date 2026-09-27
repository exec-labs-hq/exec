import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useRef, useState } from 'react';

import {
  browserAgentCapacity,
  onAgentBrowserTabClosed,
  onAgentBrowserTabOpened,
  onAgentBrowserTabReleased,
  type AgentToolCapacity,
} from '../../../../platform/tauri/browser.js';
import { computerAgentCapacity } from '../../../../platform/tauri/computer.js';

const CAPACITY_REFRESH_INTERVAL_MS = 15_000;

export interface AgentToolCapacitySnapshot {
  browser: AgentToolCapacity | null;
  computer: AgentToolCapacity | null;
}

const EMPTY_CAPACITY: AgentToolCapacitySnapshot = { browser: null, computer: null };

interface CapacityReadGate {
  inFlight: boolean;
  refreshPending: boolean;
}

function sameCapacity(left: AgentToolCapacity | null, right: AgentToolCapacity | null): boolean {
  return left?.active === right?.active && left?.limit === right?.limit;
}

/**
 * Reads aggregate capacity at a deliberately low, bounded cadence. Each tool
 * has one request in flight at most, so a slow host cannot create a backlog.
 */
export function useAgentToolCapacity(): AgentToolCapacitySnapshot {
  const [capacity, setCapacity] = useState<AgentToolCapacitySnapshot>(EMPTY_CAPACITY);
  const browserRead = useRef<CapacityReadGate>({ inFlight: false, refreshPending: false });
  const computerRead = useRef<CapacityReadGate>({ inFlight: false, refreshPending: false });

  useEffect(() => {
    let disposed = false;
    const refreshBrowser = (fromLifecycleEvent = false): void => {
      refreshCapacity(browserAgentCapacity, browserRead, 'browser', () => disposed, setCapacity, fromLifecycleEvent);
    };
    const refresh = (): void => {
      refreshBrowser();
      refreshCapacity(computerAgentCapacity, computerRead, 'computer', () => disposed, setCapacity, false);
    };
    const stops: Array<() => void> = [];
    for (const subscription of [
      onAgentBrowserTabOpened(() => refreshBrowser(true)),
      onAgentBrowserTabClosed(() => refreshBrowser(true)),
      onAgentBrowserTabReleased(() => refreshBrowser(true)),
    ]) {
      void subscription.then((stop) => {
        if (disposed) stop();
        else stops.push(stop);
      }).catch(() => {});
    }

    refresh();
    const interval = window.setInterval(refresh, CAPACITY_REFRESH_INTERVAL_MS);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      stops.forEach((stop) => stop());
    };
  }, []);

  return capacity;
}

function refreshCapacity(
  read: () => Promise<AgentToolCapacity | null>,
  gate: MutableRefObject<CapacityReadGate>,
  tool: keyof AgentToolCapacitySnapshot,
  isDisposed: () => boolean,
  setCapacity: Dispatch<SetStateAction<AgentToolCapacitySnapshot>>,
  refreshAfterInFlight: boolean,
): void {
  if (gate.current.inFlight) {
    gate.current.refreshPending ||= refreshAfterInFlight;
    return;
  }
  gate.current.inFlight = true;
  void read().then(
    (next) => {
      if (isDisposed()) return;
      setCapacity((current) => {
        if (sameCapacity(current[tool], next)) return current;
        return { ...current, [tool]: next };
      });
    },
    () => {
      if (isDisposed()) return;
      setCapacity((current) => current[tool] === null ? current : { ...current, [tool]: null });
    },
  ).finally(() => {
    gate.current.inFlight = false;
    if (!gate.current.refreshPending || isDisposed()) return;
    gate.current.refreshPending = false;
    refreshCapacity(read, gate, tool, isDisposed, setCapacity, false);
  });
}
