/**
 * WorkspaceEditor — the console's main pane, redesigned as an IDE editor that shows
 * ARTIFACTS produced by voice sessions instead of a chat transcript.
 * Renders: a breadcrumb header (repo ▸ thread) and a stack of artifact panels —
 * Tasks, Generated Code, Tool Executions (live), and Execution Timeline (live).
 * Why: the redesign forbids chat bubbles / a scrolling message list; the value
 * of a voice-driven session is its OUTPUT (what changed, what ran, what's next),
 * so the editor foregrounds those artifacts.
 * How it fits: ExecConsoleApp passes the active thread + static artifacts; the live
 * panels subscribe to the SAME core events the pill/SessionView use (agent:tool,
 * state:changed) — no fetch, no new protocol. Dense lists are edge-to-edge rows
 * (AGENTS.md), never cards.
 */
import { memo, useReducer } from 'react';
import type { AgentToolPayload, SessionState, StateChangedPayload } from '../shared/events.js';
import { useCoreEvent } from '../shared/react/index.js';
import { Icon } from '@astryxdesign/core/Icon';
import { CodeGlyph, TasksGlyph, ThreadsGlyph, ToolGlyph } from '../shared/icons.js';
import type { CodeArtifact, TaskArtifact, ThreadArtifacts } from './workspace-model.js';

// --- shared panel scaffolding ---------------------------------------------------

/** A titled artifact panel: icon + label header, then body rows. */
function Panel({
  label,
  icon,
  count,
  children,
}: {
  label: string;
  icon: Parameters<typeof Icon>[0]['icon'];
  count?: number;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="mb-7">
      <header className="mb-2.5 flex items-center gap-2">
        <Icon icon={icon} size="sm" color="secondary" />
        <h2 className="type-caption font-medium text-foreground">{label}</h2>
        {count !== undefined && count > 0 && (
          <span className="type-hint rounded-full bg-muted px-1.5 py-0.5 normal-case tabular-nums">
            {count}
          </span>
        )}
      </header>
      {children}
    </section>
  );
}

/** Dim one-line empty state for a panel with no artifacts yet. */
function PanelEmpty({ children }: { children: string }): React.JSX.Element {
  return <p className="type-caption text-muted-foreground">{children}</p>;
}

// --- Tasks panel ----------------------------------------------------------------

const TASK_TOKEN: Record<TaskArtifact['status'], { glyph: string; tint: string; label: string }> = {
  todo: { glyph: '○', tint: 'text-muted-foreground', label: 'To do' },
  doing: { glyph: '◐', tint: 'text-act', label: 'Doing' },
  done: { glyph: '●', tint: 'text-success', label: 'Done' },
};

function TaskRows({ tasks }: { tasks: TaskArtifact[] }): React.JSX.Element {
  if (tasks.length === 0) return <PanelEmpty>Tasks from your voice sessions show up here.</PanelEmpty>;
  return (
    <div className="flex flex-col">
      {tasks.map((t) => {
        const tok = TASK_TOKEN[t.status];
        return (
          <div
            key={t.id}
            className="flex items-center gap-2.5 rounded-sm px-2 py-2 transition-colors duration-(--duration-fast) hover:bg-border"
          >
            <span className={`${tok.tint} text-[13px]`}>{tok.glyph}</span>
            <span
              className={`type-caption flex-1 ${t.status === 'done' ? 'text-muted-foreground line-through' : 'text-foreground'}`}
            >
              {t.title}
            </span>
            <span className="type-hint normal-case">{tok.label}</span>
          </div>
        );
      })}
    </div>
  );
}

// --- Generated Code panel -------------------------------------------------------

function CodeCards({ code }: { code: CodeArtifact[] }): React.JSX.Element {
  if (code.length === 0) return <PanelEmpty>Generated and edited files appear here.</PanelEmpty>;
  return (
    <div className="flex flex-col gap-3">
      {code.map((c) => (
        <div key={c.id} className="overflow-hidden rounded-card border border-border">
          <div className="flex items-center gap-2 border-b border-border bg-muted px-3 py-2">
            <Icon icon={CodeGlyph} size="xsm" color="secondary" />
            <span className="font-mono text-[12.5px] text-foreground">{c.path}</span>
            <span className="type-hint ml-auto normal-case">{c.language}</span>
          </div>
          {/* Excerpt only (not the whole file). Mono, pre, horizontal-scroll so a
              long line never widens the editor column. */}
          <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12.5px] leading-relaxed text-muted-foreground">
            {c.excerpt}
          </pre>
        </div>
      ))}
    </div>
  );
}

// --- Tool Executions panel (LIVE) -----------------------------------------------

/** Live tool-run rows keyed by id (running → ok/error updates in place). Mirrors
 * SessionView's tool handling, but stored as an ordered id list. */
interface ToolState {
  order: string[];
  byId: Record<string, AgentToolPayload>;
}
type ToolAction = { type: 'tool'; tool: AgentToolPayload } | { type: 'reset' };

function toolReduce(s: ToolState, a: ToolAction): ToolState {
  if (a.type === 'reset') return { order: [], byId: {} };
  const exists = a.tool.id in s.byId;
  return {
    order: exists ? s.order : [...s.order, a.tool.id],
    byId: { ...s.byId, [a.tool.id]: a.tool },
  };
}

const toolGlyph = (s: AgentToolPayload['status']): string =>
  s === 'running' ? '◌' : s === 'ok' ? '✓' : '✕';

const ToolExecRow = memo(function ToolExecRow({ tool }: { tool: AgentToolPayload }): React.JSX.Element {
  const tint =
    tool.status === 'running'
      ? 'text-act'
      : tool.status === 'ok'
        ? 'text-success'
        : 'text-danger';
  return (
    <div className="flex items-baseline gap-2.5 rounded-sm px-2 py-1.5 font-mono text-[13px] text-muted-foreground">
      <span className={tint}>{toolGlyph(tool.status)}</span>
      <span className="text-muted-foreground">{tool.name}</span>
      <span className="truncate text-foreground">{tool.summary || ''}</span>
      <span className="ml-auto shrink-0">{(tool.elapsed_ms / 1000).toFixed(1)}s</span>
    </div>
  );
});

// --- Execution Timeline panel (LIVE) --------------------------------------------

/** A phase entry: which state the session entered and when (client clock). */
interface Phase {
  key: number;
  state: SessionState;
  ts: number;
}
type TimelineAction = { type: 'phase'; state: SessionState } | { type: 'reset' };

function timelineReduce(s: { items: Phase[]; next: number }, a: TimelineAction) {
  if (a.type === 'reset') return { items: [], next: 0 };
  // Collapse consecutive duplicates so a re-broadcast of the same state doesn't
  // spam the timeline.
  const last = s.items[s.items.length - 1];
  if (last && last.state === a.state) return s;
  return { items: [...s.items, { key: s.next, state: a.state, ts: Date.now() }], next: s.next + 1 };
}

const PHASE_DOT: Partial<Record<SessionState, string>> = {
  listening: 'bg-listen',
  ptt_capture: 'bg-listen',
  handsfree_locked: 'bg-listen',
  thinking: 'bg-agent',
  speaking: 'bg-agent',
  acting: 'bg-act',
  error: 'bg-danger',
};

// --- editor ---------------------------------------------------------------------

export interface WorkspaceEditorProps {
  /** Which panels lead: 'work' = plan/track, 'code' = build/inspect. */
  mode: 'work' | 'code';
  /** Static artifacts (tasks/code) for the active thread. */
  artifacts: ThreadArtifacts;
  /** Session id the live panels filter on (Flow D isolation). */
  sessionId: string | null;
  /** Host tab can request only the legacy task or code artifact panel. */
  view?: 'all' | 'tasks' | 'code';
}

export function WorkspaceEditor({
  mode,
  artifacts,
  sessionId,
  view = 'all',
}: WorkspaceEditorProps): React.JSX.Element {
  const [tools, dispatchTool] = useReducer(toolReduce, { order: [], byId: {} });
  const [timeline, dispatchPhase] = useReducer(timelineReduce, { items: [], next: 0 });

  useCoreEvent('agent:tool', (p) => {
    if (p.session_id === sessionId) dispatchTool({ type: 'tool', tool: p });
  });
  useCoreEvent('state:changed', (p) => dispatchPhase({ type: 'phase', state: p.state }));
  useCoreEvent('session:reset', () => {
    dispatchTool({ type: 'reset' });
    dispatchPhase({ type: 'reset' });
  });

  // Panel building blocks, so the two modes can order/select them differently.
  const tasksPanel = (
    <Panel key="tasks" label="Tasks" icon={TasksGlyph} count={artifacts.tasks.length}>
      <TaskRows tasks={artifacts.tasks} />
    </Panel>
  );
  const codePanel = (
    <Panel key="code" label="Generated Code" icon={CodeGlyph} count={artifacts.code.length}>
      <CodeCards code={artifacts.code} />
    </Panel>
  );
  const toolsPanel = (
    <Panel key="tools" label="Tool Executions" icon={ToolGlyph} count={tools.order.length}>
      {tools.order.length === 0 ? (
        <PanelEmpty>Commands and tool runs appear here as the agent works.</PanelEmpty>
      ) : (
        <div className="flex flex-col">
          {tools.order.map((id) => {
            const t = tools.byId[id];
            return t ? <ToolExecRow key={id} tool={t} /> : null;
          })}
        </div>
      )}
    </Panel>
  );
  const timelinePanel = (
    <Panel key="timeline" label="Execution Timeline" icon={ThreadsGlyph} count={timeline.items.length}>
      {timeline.items.length === 0 ? (
        <PanelEmpty>The session's phases will trace here.</PanelEmpty>
      ) : (
        <div className="flex flex-col">
          {timeline.items.map((p) => (
            <div key={p.key} className="flex items-center gap-2.5 py-1">
              <span className={`h-2 w-2 rounded-full ${PHASE_DOT[p.state] ?? 'bg-text-dim'}`} />
              <span className="type-caption text-foreground">{p.state.replace(/_/g, ' ')}</span>
              <span className="type-hint ml-auto normal-case tabular-nums">
                {new Date(p.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              </span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );

  // Work leads with planning artifacts; Code leads with build/inspect artifacts.
  const panels =
    view === 'tasks'
      ? [tasksPanel]
      : view === 'code'
        ? [codePanel]
        : mode === 'work'
          ? [tasksPanel, timelinePanel, codePanel, toolsPanel]
          : [codePanel, toolsPanel, tasksPanel, timelinePanel];

  // Keyed on mode so switching Work/Code remounts and plays .mode-in.
  return (
    <div key={mode} className="mode-in">
      {panels}
    </div>
  );
}
