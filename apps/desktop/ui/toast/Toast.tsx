/**
 * Toast card — renders the LATEST `task:updated` payload as the top-right
 * result card for backgrounded tasks (report §6 S9, Flow D).
 * Why: a task sent to the background needs one glanceable "finished / broke"
 * moment without resurrecting the pill or stealing focus.
 * How it fits: core `task:updated` → useCoreEvent → this card → click →
 * openExecConsole('session:<id>').
 *
 * Division of labor (do not blur it): the CORE owns showing, hiding, and the
 * 8 s auto-hide timer for this window (main.rs `listen_for_toasts`). This
 * component never times or hides anything — it only paints the most recent
 * payload, so whatever the window reveals is always current.
 */
import { useState, type JSX } from 'react';
import type { TaskUpdatedPayload } from '../shared/events.js';
import { openExecConsole } from '../shared/ipc.js';
import { useCoreEvent } from '../shared/react/index.js';
import { shouldRenderTaskToast } from './toast-filter.js';

/** Latest payload plus a monotonically increasing arrival counter (see `key`). */
interface Entry {
  task: TaskUpdatedPayload;
  seq: number;
}

/**
 * Whether a status string reads as a failure, for glyph color only.
 * Render-only mapping: the core owns task semantics and the free-form status
 * vocabulary; the toast just picks ✓/--success vs ⚠/--danger from it.
 */
const isFailure = (status: string): boolean => /fail|error|cancel/i.test(status);

/**
 * The one component of this window. Renders nothing until the first payload
 * arrives (the core keeps the window hidden until then anyway).
 */
export function Toast(): JSX.Element | null {
  const [entry, setEntry] = useState<Entry | null>(null);

  useCoreEvent('task:updated', (task) => {
    if (!shouldRenderTaskToast(task)) return;
    // Functional update: seq counts payloads, not renders, so every new
    // payload — even one identical in content — bumps the key below.
    setEntry((prev) => ({ task, seq: (prev?.seq ?? 0) + 1 }));
  });

  if (!entry) return null;

  const task = entry.task;
  const fail = isFailure(task.status);
  const meta = [task.status, task.phase].filter(Boolean).join(' · ');
  return (
    // Keyed remount: the old vanilla code recreated the DOM node per payload
    // so toast.css's `toast-in` entry animation replayed. Keying the card by
    // the payload counter makes React do the same recreate — the cheapest way
    // to replay a CSS animation without any class juggling.
    //
    // Styling: Tailwind utilities carry the card's look; the bare `toast`
    // class stays ONLY as the hook for toast.css's entry animation (keyframes
    // don't port to utilities). Values are 1:1 with the old css: gap 10px,
    // padding 12/14px, hairline border-border = glass not slab (index.css
    // contract), backdrop-blur-xl = the original blur(24px).
    <div
      key={entry.seq}
      className="toast flex items-center gap-2.5 px-3.5 py-3 bg-background border
        border-border rounded-card shadow-panel backdrop-blur-xl cursor-pointer"
      role="status"
      onClick={() => void openExecConsole(`session:${task.session_id}`)}
    >
      {/* 16px glyph, line-height 1 so it centers optically; color is the only
          success/failure signal the toast paints itself. */}
      <span
        className={`flex-none text-base leading-none ${fail ? 'text-danger' : 'text-success'}`}
        aria-hidden="true"
      >
        {fail ? '⚠' : '✓'}
      </span>
      {/* min-w-0 lets the title ellipsize instead of widening the card */}
      <div className="min-w-0">
        <div className="truncate type-caption">{task.summary}</div>
        <div className="mt-0.5 truncate type-hint">{task.detail || meta}</div>
      </div>
    </div>
  );
}
