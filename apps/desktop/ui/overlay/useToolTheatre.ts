/**
 * Window-lifetime store for overlay tool activity.
 * Tool events can arrive before the acting state paints, so Pill owns this hook
 * continuously and renders the latest two rows when relevant.
 */
import { useEffect, useReducer, useRef } from 'react';
import type { AgentToolPayload } from '../shared/events.js';
import { useCoreEvent } from '../shared/react/index.js';
import type { ToolRowData } from './ToolRows.js';

interface ToolListState {
  order: string[];
  byId: Record<string, ToolRowData>;
}

type ToolAction =
  | { type: 'upsert'; tool: AgentToolPayload; delayMs: number }
  | { type: 'reset' };

const EMPTY: ToolListState = { order: [], byId: {} };

function toolsReducer(state: ToolListState, action: ToolAction): ToolListState {
  if (action.type === 'reset') return EMPTY;
  const existing = state.byId[action.tool.id];
  return {
    order: existing ? state.order : [...state.order, action.tool.id],
    byId: {
      ...state.byId,
      [action.tool.id]: {
        tool: action.tool,
        delayMs: existing?.delayMs ?? action.delayMs,
      },
    },
  };
}

/** Keep ordered, id-updated rows for only the active foreground session. */
export function useToolTheatre(active: boolean, sessionId: string | null): ToolRowData[] {
  const [tools, dispatch] = useReducer(toolsReducer, EMPTY);
  const seen = useRef(new Set<string>());
  const lastInsertAt = useRef(0);
  const burst = useRef(0);

  useCoreEvent('agent:tool', (tool) => {
    if (tool.session_id !== sessionId) return;
    let delayMs = 0;
    if (!seen.current.has(tool.id)) {
      seen.current.add(tool.id);
      const now = performance.now();
      burst.current = now - lastInsertAt.current < 160 ? burst.current + 1 : 0;
      lastInsertAt.current = now;
      delayMs = burst.current * 40;
    }
    dispatch({ type: 'upsert', tool, delayMs });
  });

  useEffect(() => {
    if (active) return;
    dispatch({ type: 'reset' });
    seen.current.clear();
    lastInsertAt.current = 0;
    burst.current = 0;
  }, [active]);

  return tools.order
    .map((id) => tools.byId[id])
    .filter((row): row is ToolRowData => row !== undefined);
}
