import { useCallback, useEffect, useRef, useState } from 'react';

import type { PanelInventoryItem, PanelInventoryPort } from '../model/resource-panel-ports.js';

export interface ResourceInventory {
  items: readonly PanelInventoryItem[];
  status: 'idle' | 'loading' | 'ready' | 'partial' | 'failed';
  truncated?: boolean;
  refresh: () => void;
}

/**
 * Reads the native catalog each time the panel is shown and whenever `version` changes (the chat saw a new
 * result), so the list stays current without a refresh button. Never reveals anything.
 */
export function useResourceInventory(port: PanelInventoryPort | undefined, shown: boolean, version = ''): ResourceInventory {
  const [state, setState] = useState<Pick<ResourceInventory, 'items' | 'status' | 'truncated'>>({ items: [], status: 'idle' });
  const latest = useRef(port);
  latest.current = port;
  const alive = useRef(true);
  const token = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const refresh = useCallback(() => {
    const current = latest.current;
    if (!current) return;
    const mine = ++token.current;
    setState((previous) => ({ ...previous, status: 'loading' }));
    current.list().then(
      (answer) => {
        if (!alive.current || token.current !== mine) return;
        const page = 'items' in answer ? answer : { items: answer, failedKinds: [], truncated: false };
        setState((previous) => ({
          items: [...page.items, ...previous.items.filter((item) => page.failedKinds.includes(item.kind))],
          status: page.failedKinds.length ? 'partial' : 'ready', truncated: page.truncated,
        }));
      },
      () => { if (alive.current && token.current === mine) setState((previous) => ({ ...previous, status: 'failed' })); },
    );
  }, []);
  useEffect(() => { if (shown) refresh(); }, [shown, version, refresh]);
  return { ...state, refresh };
}
