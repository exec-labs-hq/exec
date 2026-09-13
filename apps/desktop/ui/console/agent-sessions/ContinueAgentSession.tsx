/**
 * Choosing where a previous session continues, and saying what that means.
 *
 * Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
 *
 * ## Why there is a confirmation at all
 *
 * Continuing hands part of one session's history to a different agent. Even
 * when the destination is the same vendor, the boundary is worth naming once,
 * because "share this with Claude" is a decision and not a side effect of
 * picking a menu item.
 *
 * What is shared is a handover: the destination is told which agent ran the
 * earlier session, which directory it ran in, and where its transcript file is,
 * and it reads that transcript itself. So the confirmation says exactly that,
 * including the part people would rather not read - that the destination is
 * given the earlier session's location. A disclosure that omits the
 * uncomfortable half is not a disclosure.
 *
 * ## Why unavailable agents are absent
 *
 * A destination that cannot start is not offered. A disabled wall of agents
 * teaches nothing and invites a click that can only fail. Chat agents come from
 * the harnesses the Host reports ready; terminal agents from the curated
 * catalog entries that were actually found on this computer. Native code
 * re-validates both, so this list is a courtesy rather than the control.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import type { AgentSessionReason, AgentSessionSummary } from '../../shared/ipc.js';
import { HarnessIcon } from '../HarnessIcon.js';
import { useReadyHarnesses } from '../harness-inventory.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from '../terminal-agent-catalog.js';
import { AGENT_SESSIONS_COPY as COPY } from './agent-session-copy.js';

interface Destination {
  id: string;
  name: string;
  icon: string;
}

export function ContinueAgentSession({
  session,
  onCancel,
  onConfirm,
}: {
  session: AgentSessionSummary;
  onCancel: () => void;
  onConfirm: (destinationAgentId: string) => Promise<void>;
}): React.JSX.Element {
  const { items: harnesses } = useReadyHarnesses();
  const { items: terminalCatalog } = useTerminalAgentCatalog();
  const [chosen, setChosen] = useState<Destination | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const chatDestinations = useMemo<Destination[]>(
    () => harnesses.map((harness) => ({
      id: `chat:${harness.harnessId}`,
      name: harness.displayName,
      icon: harness.harnessId,
    })),
    [harnesses],
  );
  const terminalDestinations = useMemo<Destination[]>(
    () => launchableTerminalAgents(terminalCatalog).map((agent) => ({
      // The `terminal:` prefix is what native code routes on. Curated ids
      // arrive qualified, so the prefix is stripped back to the catalog key.
      id: `terminal:${agent.id.replace(/^terminal:curated:/, '')}`,
      name: agent.displayName,
      icon: agent.icon,
    })),
    [terminalCatalog],
  );
  const destinationCount = chatDestinations.length + terminalDestinations.length;

  // Escape closes the chooser first and the whole flow second, so a person can
  // always step back one decision rather than losing both.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (chosen) setChosen(null);
      else onCancel();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [chosen, onCancel]);

  useEffect(() => {
    panelRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [chosen]);

  const confirm = (): void => {
    // State updates are asynchronous. The ref closes the short interval before
    // React disables the button, during which a double click otherwise starts
    // a second destination session.
    if (submittingRef.current || chosen === null) return;
    submittingRef.current = true;
    setSubmitting(true);
    void onConfirm(chosen.id).finally(() => {
      submittingRef.current = false;
      setSubmitting(false);
    });
  };

  return (
    <div
      className="absolute inset-0 z-30 flex items-end bg-background/70 backdrop-blur-[1px]"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={chosen ? `Continue with ${chosen.name}?` : COPY.continue}
        className="max-h-[70%] w-full overflow-y-auto border-t border-border bg-sidebar px-3 py-3 shadow-panel"
      >
        {chosen === null ? (
          <>
            <div className="px-1 pb-2">
              <h2 className="text-[12.5px] font-medium text-foreground">{COPY.continue}</h2>
              <p className="pt-1 text-[11.5px] text-muted-foreground leading-relaxed">
                {continuationExplanation(session.resumeReason)} Choose an agent below to continue where you left off.
              </p>
            </div>
            {destinationCount === 0 ? (
              <p className="px-1 py-2 text-[12px] text-muted-foreground">
                No agents are available on this computer yet.
              </p>
            ) : (
              <>
                <DestinationGroup label="Chat agents" items={chatDestinations} onPick={setChosen} />
                <DestinationGroup
                  label="Terminal agents"
                  items={terminalDestinations}
                  onPick={setChosen}
                />
              </>
            )}
            <div className="mt-2 flex justify-end">
              <button type="button" onClick={onCancel} className={GHOST_BUTTON}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 className="px-1 text-[12.5px] font-medium text-foreground">
              Continue with {chosen.name}?
            </h2>
            {/* Literal, not reassuring - including the second sentence, which
                is the one a person would want to know before agreeing. */}
            <p className="px-1 pt-1.5 text-[12px] text-muted-foreground">
              {chosen.name} will use this session as read-only history, and will be given the location of that session&apos;s transcript so it can read it.
              This repository stays the source of truth.
            </p>
            <div className="mt-3 flex justify-end gap-1">
              <button
                type="button"
                onClick={() => setChosen(null)}
                disabled={submitting}
                className={GHOST_BUTTON}
              >
                Back
              </button>
              <button
                type="button"
                onClick={confirm}
                disabled={submitting}
                aria-busy={submitting}
                className={PRIMARY_BUTTON}
              >
                {submitting ? 'Continuing…' : 'Continue'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function DestinationGroup({
  label,
  items,
  onPick,
}: {
  label: string;
  items: readonly Destination[];
  onPick: (destination: Destination) => void;
}): React.JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div className="pb-1">
      <h3 className="px-1 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground">{label}</h3>
      {items.map((destination) => (
        <button
          key={destination.id}
          type="button"
          onClick={() => onPick(destination)}
          className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
        >
          <HarnessIcon harnessId={destination.icon} label="" />
          <span className="min-w-0 flex-1 truncate">{destination.name}</span>
        </button>
      ))}
    </div>
  );
}

const GHOST_BUTTON =
  'rounded-sm px-2 py-1 text-[12px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted';

const PRIMARY_BUTTON =
  'rounded-sm bg-primary px-2.5 py-1 text-[12px] text-primary-foreground outline-none transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:opacity-90';

function continuationExplanation(reason: AgentSessionReason | null): string {
  switch (reason) {
    case 'working_copy_unavailable':
      return 'The project folder this session used was deleted or moved from your computer.';
    case 'repository_unavailable':
      return 'The project folder this session used is not open in Exec right now.';
    case 'destination_unavailable':
      return 'The original agent is not available on this computer.';
    case 'resume_unsupported':
      return 'The original agent cannot reopen past sessions in a terminal.';
    case 'source_changed':
    case 'source_unavailable':
      return 'The original session file is no longer available on disk.';
    default:
      return 'This session cannot be reopened directly in its original terminal.';
  }
}

