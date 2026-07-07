/**
 * Actions — the pill's ▷/⤢/✕ button cluster, shared by every face.
 * Renders inside each face's row-top; which buttons a state shows (all three
 * stay in the DOM, exactly like the old static skeleton) and the S3/S4
 * hover-reveal are state-conditional Tailwind classes computed here — the
 * former overlay.css `#pill[data-state] …` visibility matrix, moved next to
 * the state prop it keyed on. Box/hover looks come from overlay.css's kept
 * `button` skin (shared with ApprovalGate — see overlay.css header).
 * Why: the ✕ mapping (locked session ENDS, everything else aborts) must be
 * identical on every face — one component keeps it from drifting per face.
 * How it fits: face row-top → these buttons → ipc.ts commands → Rust core.
 */
import type { JSX } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { IconButton } from '@astryxdesign/core/IconButton';
import type { SessionState } from '../../shared/events.js';
import { backgroundCurrent, cancel, endSession, expandSession } from '../../shared/ipc.js';

/** The face's state decides ✕ semantics; sessionId gates ⤢ (Flow F). */
export function Actions({
  state,
  sessionId,
}: {
  state: SessionState;
  sessionId: string | null;
}): JSX.Element {
  // S3/S4 progressive disclosure (§2.1): the resting pill stays minimal — the
  // cluster is invisible until the pointer is over the pill (group-hover keys
  // on #pill's `group`). Same two states also reveal ⤢, so one flag serves both.
  const hoverReveal = state === 'ptt_capture' || state === 'handsfree_locked';
  return (
    <HStack gap={1.5} align="center" className={'pill-actions' + (hoverReveal ? ' pill-actions--hover' : '')}>
      <Button
        id="btn-bg"
        // ▷ exists only while tools run — backgrounding a non-turn is meaningless
        className={state === 'acting' ? 'pill-action-button' : 'hidden'}
        label="Background"
        variant="ghost"
        size="sm"
        icon={<span aria-hidden="true">↘</span>}
        tooltip="Continue in background"
        onClick={() => void backgroundCurrent()} // Flow D: detach; a toast fires when it finishes
      />
      <IconButton
        id="btn-expand"
        className={hoverReveal ? 'pill-action-button' : 'hidden'}
        label="Expand to Hub"
        icon={<span aria-hidden="true">↗</span>}
        variant="ghost"
        size="lg"
        tooltip="Expand to Hub"
        onClick={() => {
          if (sessionId) void expandSession(sessionId); // Flow F: hub first, then collapse
        }}
      />
      <IconButton
        id="btn-close"
        // S2 is a sub-second waking face — zero chrome, not even ✕
        className={state === 'listening' ? 'hidden' : 'pill-action-button'}
        label="Dismiss"
        icon={<span aria-hidden="true">×</span>}
        variant="ghost"
        size="lg"
        tooltip="Dismiss"
        onClick={() => {
          // Locked hands-free sessions END on ✕; every other face just aborts
          // whatever is in flight and falls back to idle.
          void (state === 'handsfree_locked' ? endSession() : cancel());
        }}
      />
    </HStack>
  );
}
