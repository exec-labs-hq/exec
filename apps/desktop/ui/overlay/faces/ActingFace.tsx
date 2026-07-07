/**
 * ActingFace — S7 'acting': the tool theatre. Renders amber rows (via
 * <ToolRows/>) and the HITL gate (via <ApprovalGate/>) from props; the DATA
 * lives one level up in <Pill/> (useToolTheatre below + Pill's gate store).
 * Why: the core emits the first agent:tool 'running' row — and, for a
 * high-risk first tool, agent:approval_needed — microseconds after (or, via
 * the coalescing state pump, even before) the 'acting' broadcast. A listener
 * registered on this face's mount would miss them (tauri never replays
 * events), leaving the theatre empty and, for the gate, parking the core on
 * its approval oneshot forever. Pill never unmounts, so it never misses.
 * How it fits: agent:tool → useToolTheatre (called by Pill) → rows prop →
 * <ToolRows/>; agent:approval_needed → Pill's gate store → gate prop →
 * <ApprovalGate/> → approve(); ▷ → backgroundCurrent(). Leaving 'acting'
 * resets both stores up in Pill (the old explicit clearApproval/row reset).
 */
import { useEffect, useReducer, useRef, type JSX } from 'react';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { VStack } from '@astryxdesign/core/VStack';
import type { AgentToolPayload, ApprovalNeededPayload, SessionState } from '../../shared/events.js';
import { useCoreEvent } from '../../shared/react/index.js';
import { Actions } from './Actions';
import { ApprovalGate } from './ApprovalGate';
import { ToolRows, type ToolRowData } from './ToolRows';

// --- tool-row reducer: an id-keyed upsert map, insertion-ordered ---------------

interface ToolListState {
  /** Insertion order — rows render top-to-bottom in arrival order. */
  order: string[];
  byId: Record<string, ToolRowData>;
}

/** One agent:tool payload plus the stagger computed at dispatch time, or the
 * leave-acting reset. */
type ToolAction = { type: 'upsert'; tool: AgentToolPayload; delayMs: number } | { type: 'reset' };

/** Pure upsert: new id appends, known id patches in place. The insert-time
 * delayMs is kept on updates so a status flip never re-staggers the row.
 * (The impure clock work lives in the event handler, not here — StrictMode
 * replays reducers in dev and a replayed `performance.now()` would drift.) */
function toolsReducer(s: ToolListState, a: ToolAction): ToolListState {
  if (a.type === 'reset') return EMPTY;
  const existing = s.byId[a.tool.id];
  return {
    order: existing ? s.order : [...s.order, a.tool.id],
    byId: { ...s.byId, [a.tool.id]: { tool: a.tool, delayMs: existing?.delayMs ?? a.delayMs } },
  };
}

const EMPTY: ToolListState = { order: [], byId: {} };

// --- the theatre store (lives in Pill — see file header) -------------------------

/**
 * Window-lifetime agent:tool store. `active` = the FSM is in 'acting';
 * LEAVING acting resets the rows (the old unmount-was-the-reset semantics) —
 * entering must NOT, because the first rows can land before the 'acting'
 * broadcast reaches this webview. `sessionId` is the board's live session:
 * only its rows enter the theatre (Flow D — a backgrounded turn's detached
 * pipeline keeps emitting rows that belong to the OLD conversation).
 * Called by <Pill/> only.
 */
export function useToolTheatre(active: boolean, sessionId: string | null): ToolRowData[] {
  const [tools, dispatch] = useReducer(toolsReducer, EMPTY);

  // Stagger bookkeeping (report §10): NEW rows landing within one burst
  // (≤160ms apart) get 40ms-apart animation delays; a lone row starts
  // instantly. Updates to known ids must not advance the burst clock.
  const seen = useRef(new Set<string>());
  const lastInsertAt = useRef(0);
  const burst = useRef(0);

  useCoreEvent('agent:tool', (tool) => {
    // Flow D guard: drop rows from any session that isn't the live one.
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
    if (!active) {
      // Turn moved on (or the pill hid): clear rows AND the stagger clock so
      // the next acting entry animates from a cold start. Idempotent — safe
      // under StrictMode's replayed effects.
      dispatch({ type: 'reset' });
      seen.current.clear();
      lastInsertAt.current = 0;
      burst.current = 0;
    }
  }, [active]);

  return tools.order.map((id) => tools.byId[id]).filter((r): r is ToolRowData => r !== undefined);
}

// --- the face ---------------------------------------------------------------------

/** S7: tool rows + HITL gate + ▷ background — render-only; Pill owns the data. */
export function ActingFace({
  state,
  sessionId,
  rows,
  gate,
}: {
  state: SessionState;
  sessionId: string | null;
  rows: ToolRowData[];
  gate: ApprovalNeededPayload | null;
}): JSX.Element {
  return (
    <VStack gap={2} justify="center" className="pill-face">
      <HStack gap={3} align="center" className="pill-main-row">
        <StatusDot variant="warning" label="Working" isPulsing className="pill-status-dot" />
        <Heading level={3} maxLines={1} className="pill-primary">Working</Heading>
        <Actions state={state} sessionId={sessionId} />
      </HStack>
      <ToolRows rows={rows} />
      {/* One gate at a time: a new payload replaces any prior card (fresh key). */}
      <div id="approval">{gate && <ApprovalGate key={gate.id} gate={gate} />}</div>
    </VStack>
  );
}
