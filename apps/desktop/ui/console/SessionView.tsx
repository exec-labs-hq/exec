/**
 * Session transcript view — the console's main pane, a bigger mirror of the pill.
 * Renders: user/agent turn rows (ember/periwinkle left borders) and amber tool
 * rows, streaming live as the core emits them.
 * Why: Flow F expands a live conversation into the console with zero interruption;
 * that only works because this view is *just a second subscriber* to the same
 * event stream the pill renders (report §9) — no fetch, no handoff protocol.
 * How it fits: stt:partial/stt:final/agent:token/agent:tool → useCoreEvent →
 * reducer appends/updates transcript items → memoized rows re-render one at a
 * time; CSS left-border accents say who spoke.
 * Perf: tokens land every 30–80ms, so this component IS the re-render leaf —
 * main.tsx never re-renders per token, and memo() on the row components keeps
 * each dispatch to a single changed row (report §10).
 */
import { memo, useEffect, useReducer, useRef } from 'react';
import type { AgentToolPayload, TaskUpdatedPayload } from '../shared/events.js';
import { useCoreEvent } from '../shared/react/index.js';
// Same 28px display title as the static pages — one exported style, no drift.
import { PAGE_TITLE } from './Pages';

// --- transcript model ----------------------------------------------------------

/** A committed-or-streaming spoken/written turn. `final` locks the CSS dim. */
interface TurnItem {
  kind: 'turn';
  key: number;
  who: 'user' | 'agent';
  text: string;
  final: boolean;
}

/** A tool step in transcript order; updated in place as running→ok/error. */
interface ToolItem {
  kind: 'tool';
  key: number;
  tool: AgentToolPayload;
}

/** One background worker progress row. */
interface TaskItem {
  kind: 'task';
  key: number;
  task: TaskUpdatedPayload;
}

type Item = TurnItem | ToolItem | TaskItem;

/** Reducer state. openUser/openAgent hold the KEY of the still-streaming turn
 * (null once committed) — turn lifecycle is driven purely by event order,
 * exactly like the pill. A partial opens/rewrites the user turn; stt:final
 * commits it AND closes the open agent turn so the next reply starts a fresh
 * row. The agent's first token (or a tool step) also commits a still-open user
 * turn, as a fallback for any path that produced no final. */
interface TranscriptState {
  items: Item[];
  openUser: number | null;
  openAgent: number | null;
  next: number;
}

const INITIAL: TranscriptState = { items: [], openUser: null, openAgent: null, next: 0 };

type Action =
  | { type: 'reset' }
  | { type: 'stt_partial'; text: string }
  | { type: 'stt_final'; text: string }
  | { type: 'token'; text: string }
  | { type: 'tool'; tool: AgentToolPayload }
  | { type: 'task'; task: TaskUpdatedPayload };

/** Replace one turn's text (and optionally commit it) without touching the
 * other items — untouched rows keep their identity so memo() skips them. */
function withTurnText(items: Item[], key: number, text: string, final: boolean): Item[] {
  return items.map((it) =>
    it.kind === 'turn' && it.key === key ? { ...it, text, final } : it,
  );
}

/** Commit the open user turn (lock its dim) without changing its text — used
 * when the agent starts responding, since no stt:final arrives to commit it. */
function commitTurn(items: Item[], key: number): Item[] {
  return items.map((it) => (it.kind === 'turn' && it.key === key ? { ...it, final: true } : it));
}

/** The event-order state machine (render inputs only — the core is the brain). */
function reduce(s: TranscriptState, a: Action): TranscriptState {
  switch (a.type) {
    case 'reset':
      return INITIAL;
    case 'stt_partial': {
      // User speaking again closes the agent's turn; partials rewrite, never append.
      if (s.openUser !== null) {
        return { ...s, openAgent: null, items: withTurnText(s.items, s.openUser, a.text, false) };
      }
      const item: Item = { kind: 'turn', key: s.next, who: 'user', text: a.text, final: false };
      return { ...s, openAgent: null, openUser: s.next, next: s.next + 1, items: [...s.items, item] };
    }
    case 'stt_final': {
      // A finalized utterance closes any open agent turn (so the NEXT reply's
      // tokens start a fresh agent row, not append to the last one) and commits
      // the user row. Short utterances arrive as final-only with no prior
      // partial, so this branch must reset openAgent just like stt_partial does
      // — otherwise every reply concatenates into the first agent bubble.
      if (s.openUser !== null) {
        return {
          ...s,
          openUser: null,
          openAgent: null,
          items: withTurnText(s.items, s.openUser, a.text, true),
        };
      }
      const item: Item = { kind: 'turn', key: s.next, who: 'user', text: a.text, final: true };
      return { ...s, openAgent: null, next: s.next + 1, items: [...s.items, item] };
    }
    case 'token': {
      // The agent responding commits the user's turn (no stt:final does it).
      const items0 = s.openUser !== null ? commitTurn(s.items, s.openUser) : s.items;
      // Append: tokens stream, never rewrite.
      if (s.openAgent !== null) {
        const key = s.openAgent;
        const items = items0.map((it) =>
          it.kind === 'turn' && it.key === key ? { ...it, text: it.text + a.text } : it,
        );
        return { ...s, openUser: null, items };
      }
      const item: Item = { kind: 'turn', key: s.next, who: 'agent', text: a.text, final: false };
      return {
        ...s,
        openUser: null,
        openAgent: s.next,
        next: s.next + 1,
        items: [...items0, item],
      };
    }
    case 'tool': {
      // Same id re-emitted = the row updates in place (running→ok/error, S7 style).
      if (s.items.some((it) => it.kind === 'tool' && it.tool.id === a.tool.id)) {
        const items = s.items.map((it) =>
          it.kind === 'tool' && it.tool.id === a.tool.id ? { ...it, tool: a.tool } : it,
        );
        return { ...s, items };
      }
      // A new tool step also means the agent is acting on the user's turn, so
      // commit that open user row too — a turn that yields ONLY tool calls (no
      // tokens) would otherwise leave openUser set, and the next utterance's
      // partial would overwrite the previous user row in place.
      const items0 = s.openUser !== null ? commitTurn(s.items, s.openUser) : s.items;
      // A tool step interleaves with the agent's words; keep transcript order
      // by closing the open agent turn so later tokens start a new one.
      const item: Item = { kind: 'tool', key: s.next, tool: a.tool };
      return {
        ...s,
        openUser: null,
        openAgent: null,
        next: s.next + 1,
        items: [...items0, item],
      };
    }
    case 'task': {
      const item: Item = { kind: 'task', key: s.next, task: a.task };
      return { ...s, openAgent: null, next: s.next + 1, items: [...s.items, item] };
    }
  }
}

// --- row components (memo = the per-token re-render boundary) --------------------

/** One turn row. Left border = who has the floor: ember = you, periwinkle =
 * agent — same glow language as the pill. Streaming rows sit slightly dim
 * until `final` locks them in (opacity only). */
const TurnRow = memo(function TurnRow({ item }: { item: TurnItem }): React.JSX.Element {
  const accent = item.who === 'user' ? 'border-listen' : 'border-agent';
  return (
    <div className={`border-l-2 py-0.5 pl-3.5 ${accent}`}>
      <div className="type-hint mb-1">{item.who === 'user' ? 'You' : 'Agent'}</div>
      {/* transcripts are mono pre-wrap; break-word so a pasted path/URL can
          never widen the reading column. NB: the arbitrary [word-break:…]
          class must stay whitespace-delimited — flush against `${` Tailwind's
          scanner reads an invalid token and drops it from the build. */}
      <div
        className={`type-transcript whitespace-pre-wrap [word-break:break-word] ${
          item.final ? '' : 'opacity-85'
        }`}
      >
        {item.text}
      </div>
    </div>
  );
});

/** Status glyph for a tool row — mirrors the pill's S7 vocabulary. */
function toolGlyph(status: AgentToolPayload['status']): string {
  if (status === 'running') return '◌';
  return status === 'ok' ? '✓' : '✕';
}

/** One tool row; status picks the glyph tint — amber while running (matching
 * the amber left border = tools executing), green/red once settled. */
const ToolRow = memo(function ToolRow({ item }: { item: ToolItem }): React.JSX.Element {
  const t = item.tool;
  const glyphTint =
    t.status === 'running' ? 'text-act' : t.status === 'ok' ? 'text-success' : 'text-danger';
  return (
    <div
      className={
        'flex items-baseline gap-2.5 border-l-2 border-act px-2.5 py-1.5 ' +
        'font-mono text-[13px] text-muted-foreground' // 13px mono — console's own scale, not a type-* class
      }
      data-status={t.status}
    >
      <span className={glyphTint}>{toolGlyph(t.status)}</span>
      <span className="text-foreground">{t.summary || t.name}</span>
      <span className="ml-auto">{(t.elapsed_ms / 1000).toFixed(1)}s</span>
    </div>
  );
});

/** One background task row. It deliberately follows the transcript row rhythm:
 * border, metadata, compact summary, optional detail. */
const TaskRow = memo(function TaskRow({ item }: { item: TaskItem }): React.JSX.Element {
  const t = item.task;
  const failed = /fail|error|blocked|cancel/i.test(t.status);
  const tint = failed ? 'border-danger' : 'border-act';
  const glyphTint = failed ? 'text-danger' : 'text-act';
  const meta = [t.status, t.phase].filter(Boolean).join(' · ');
  return (
    <div className={`border-l-2 py-1 pl-3.5 ${tint}`}>
      <div className="type-hint mb-1 flex items-center gap-2">
        <span className={glyphTint}>{failed ? '⚠' : '▸'}</span>
        <span>Worker</span>
        {meta && <span className="text-muted-foreground">{meta}</span>}
      </div>
      <div className="type-caption truncate text-foreground">{t.summary}</div>
      {t.detail && <div className="type-hint mt-0.5 truncate">{t.detail}</div>}
    </div>
  );
});

// --- component ---------------------------------------------------------------------

/** The transcript pane. `sessionId` changing to a new session clears the log;
 * it never flips back to null mid-run, so an ended session's transcript stays
 * readable until the next one starts (old-console behavior preserved). */
export function SessionView({ sessionId }: { sessionId: string | null }): React.JSX.Element {
  const [ts, dispatch] = useReducer(reduce, INITIAL);

  // New session (or boot) → fresh log. Dispatching reset on mount is a no-op,
  // so StrictMode's replayed effect is harmless.
  useEffect(() => {
    dispatch({ type: 'reset' });
  }, [sessionId]);

  // Onboarding finished → drop the practice exchange this pane accumulated while
  // hidden. The session id is unchanged (one process = one session), so the
  // sessionId effect above can't catch it; the core clears itself in lockstep.
  useCoreEvent('session:reset', () => dispatch({ type: 'reset' }));

  // The transcript is a pure event mirror — same subscriptions as the pill,
  // which is exactly what makes Flow F's zero-interruption handoff free (§9).
  // agent:* carry a session_id and MUST be filtered on it (Flow D): a
  // backgrounded turn's detached pipeline keeps emitting after a new
  // foreground session takes the board, and appending everything would
  // interleave the old turn's output into this pane's transcript.
  useCoreEvent('stt:partial', (p) => dispatch({ type: 'stt_partial', text: p.text }));
  useCoreEvent('stt:final', (p) => dispatch({ type: 'stt_final', text: p.text }));
  useCoreEvent('agent:token', (p) => {
    if (p.session_id === sessionId) dispatch({ type: 'token', text: p.text });
  });
  useCoreEvent('agent:tool', (p) => {
    if (p.session_id === sessionId) dispatch({ type: 'tool', tool: p });
  });
  useCoreEvent('task:updated', (p) => {
    if (p.session_id === sessionId) dispatch({ type: 'task', task: p });
  });

  // Keep the newest turn visible — a transcript that scrolls away from the
  // live sentence reads as frozen. But a user who scrolled up is reading:
  // only auto-follow while they were already at (or near) the bottom.
  const logRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    const el = logRef.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [ts.items]);

  const empty = ts.items.length === 0;
  return (
    <>
      <h1 className={PAGE_TITLE}>{sessionId ? 'Live session' : 'Sessions'}</h1>
      {/* Both panes stay mounted (display toggle, like the old view) so the
          scroll container keeps its position across empty↔filled flips. */}
      <div
        className="flex flex-col gap-3.5 overflow-y-auto pb-3"
        ref={logRef}
        style={{ display: empty ? 'none' : undefined }}
        onScroll={() => {
          const el = logRef.current;
          if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
      >
        {ts.items.map((it) =>
          it.kind === 'turn' ? (
            <TurnRow key={it.key} item={it} />
          ) : it.kind === 'tool' ? (
            <ToolRow key={it.key} item={it} />
          ) : (
            <TaskRow key={it.key} item={it} />
          ),
        )}
      </div>
      <div className="text-muted-foreground" style={{ display: empty ? undefined : 'none' }}>
        {sessionId ? 'Listening — say something.' : 'Sessions appear here as you talk.'}
      </div>
    </>
  );
}
