import { useEffect, useRef, useState } from 'react';
import type { MemorySettings, MemoryWriterRouteCandidate } from '../../memory/public.js';
import { HarnessIcon } from '../../agents/public.js';
import { availableWorkerAgents, promotedManagedHarnessId, type AvailableAgent } from '../agents/public.js';
import { getHarnessInventory } from '../../../platform/tauri/harness/catalog.js';
import { getTerminalAgentCatalog } from '../../../platform/tauri/terminal/catalog.js';
import { SettingsButton, SettingsGroup } from '../primitives/public.js';
import { CandidateRow } from './CandidateRow.js';
import {
  canSaveAgent,
  createFallbackCandidate,
  DEFAULT_WRITER_HARNESS,
  hasDuplicateFallback,
  lessonWriterPatch,
  removeCandidateSafely,
  reorderCandidates,
} from './model.js';

interface WriterRouteGroupProps {
  settings: MemorySettings;
  onSave: (patch: ReturnType<typeof lessonWriterPatch>) => Promise<void>;
}

export function WriterRouteGroup({ settings, onSave }: WriterRouteGroupProps): React.JSX.Element {
  const [agents, setAgents] = useState<AvailableAgent[]>(() => availableWorkerAgents());
  // Until the catalog has loaded, an agent missing from `agents` is unknown, not gone.
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const resolveCandidates = (input: MemoryWriterRouteCandidate[]): MemoryWriterRouteCandidate[] => {
    if (input.length === 0) {
      return [
        {
          interface_mode: 'managed',
          harness_id: DEFAULT_WRITER_HARNESS,
          model_id: null,
          model_effort: null,
        },
      ];
    }
    return input.map((candidate) => {
      const promoted = promotedManagedHarnessId(candidate.interface_mode, candidate.harness_id);
      return promoted ? { ...candidate, interface_mode: 'managed', harness_id: promoted } : candidate;
    });
  };

  const [candidates, setCandidates] = useState<MemoryWriterRouteCandidate[]>(() =>
    resolveCandidates(settings.writer_route.candidates),
  );
  const [saving, setSaving] = useState(false);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const activePointerId = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([getHarnessInventory(), getTerminalAgentCatalog()])
      .then(([inventory, terminalAgents]) => {
        if (!live) return;
        setAgents(availableWorkerAgents(inventory.items, terminalAgents.items));
        setCatalogLoaded(true);
      })
      .catch(() => {
        if (live) setAgents(availableWorkerAgents());
      });
    return () => {
      live = false;
    };
  }, []);

  // Update local candidates state when settings change from outside
  useEffect(() => {
    setCandidates(resolveCandidates(settings.writer_route.candidates));
  }, [settings.writer_route.candidates]);

  const resetDrag = (): void => {
    activePointerId.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
  };

  const candidateIndexAt = (clientX: number, clientY: number): number | null => {
    const element = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-candidate-index]');
    const index = Number(element?.dataset.candidateIndex);
    return Number.isInteger(index) ? index : null;
  };

  const handlePointerDragStart = (event: React.PointerEvent<HTMLButtonElement>, index: number): void => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    activePointerId.current = event.pointerId;
    setDraggingIndex(index);
    setDropIndex(index);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (activePointerId.current === null) return;
    setDropIndex(candidateIndexAt(event.clientX, event.clientY));
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (activePointerId.current !== event.pointerId) return;
    if (draggingIndex !== null && dropIndex !== null && dropIndex !== draggingIndex) {
      setCandidates((current) => reorderCandidates(current, draggingIndex, dropIndex));
    }
    resetDrag();
  };

  const move = (index: number, delta: number): void => {
    setCandidates((current) => reorderCandidates(current, index, index + delta));
  };

  const removeCandidate = (index: number): void => {
    setCandidates((current) => removeCandidateSafely(current, index));
  };

  const patchCandidate = (index: number, patch: Partial<MemoryWriterRouteCandidate>): void => {
    setCandidates((current) =>
      current.map((candidate, candidateIndex) =>
        candidateIndex === index ? { ...candidate, ...patch } : candidate,
      ),
    );
  };

  const addCandidate = (): void => {
    setCandidates((current) => {
      if (current.length >= 2) return current;
      return [...current, createFallbackCandidate(current[0], agents)];
    });
  };

  const routeError =
    candidates.length === 0
      ? 'Add a primary coding agent before saving.'
      : candidates.length > 2
        ? 'Keep one primary coding agent and one fallback.'
        : hasDuplicateFallback(candidates)
          ? 'Choose a different coding agent or model for the fallback.'
          : candidates.some((candidate) => !canSaveAgent(candidate, agents, catalogLoaded))
            ? 'Choose a coding agent that can write lessons.'
            : null;

  const save = async (): Promise<void> => {
    if (routeError) return;
    setSaving(true);
    try {
      await onSave(lessonWriterPatch(candidates));
    } finally {
      setSaving(false);
    }
  };

  const shownHarnesses = Array.from(new Set(candidates.map((c) => c.harness_id)));

  return (
    <SettingsGroup title="Lesson writer" labelledBy="memory-lesson-writer-heading" overflowVisible={true}>
      <div>
        {/* Sleek top header matching orchestration aesthetic */}
        <div className="flex w-full items-center justify-between gap-2 px-3.5 py-3">
          <span className="min-w-0 flex-1">
            <span className="block truncate type-caption font-medium text-foreground">
              Lesson writer
            </span>
            <span className="mt-0.5 block truncate type-hint normal-case tracking-normal text-muted-foreground">
              Writes reusable lessons from finished chats.
            </span>
          </span>
          {shownHarnesses.length > 0 && (
            <span className="flex shrink-0 items-center gap-1 rounded-sm bg-muted/60 px-1.5 py-1">
              {shownHarnesses.slice(0, 4).map((harnessId) => (
                <HarnessIcon key={harnessId} harnessId={harnessId} label="" size="sm" />
              ))}
              {shownHarnesses.length > 4 && (
                <span className="type-hint text-muted-foreground">+{shownHarnesses.length - 4}</span>
              )}
            </span>
          )}
        </div>

        {/* Content body */}
        <div
          className="border-t border-border bg-card/40 px-3.5 py-3"
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={resetDrag}
        >
          <div className="grid gap-2">
            {candidates.length === 0 && (
              <p className="type-hint normal-case tracking-normal text-muted-foreground">
                Add a primary coding agent before saving.
              </p>
            )}

            <div className="grid gap-1.5">
              {candidates.map((candidate, index) => (
                <CandidateRow
                  key={`${candidate.harness_id}:${index}`}
                  candidate={candidate}
                  index={index}
                  totalCandidates={candidates.length}
                  agents={agents}
                  dragging={draggingIndex === index}
                  dropTarget={dropIndex === index}
                  onPointerDragStart={handlePointerDragStart}
                  onMove={move}
                  onRemove={removeCandidate}
                  onPatch={patchCandidate}
                />
              ))}
            </div>

            {candidates.length === 1 && (
              <div>
                <SettingsButton
                  label="Add fallback"
                  variant="secondary"
                  disabled={agents.length === 0}
                  onClick={addCandidate}
                />
              </div>
            )}

            {routeError && (
              <p className="type-hint normal-case tracking-normal text-warning">{routeError}</p>
            )}

            <div className="flex justify-end pt-1">
              <SettingsButton
                label="Save"
                variant="primary"
                disabled={routeError !== null}
                busy={saving}
                busyLabel="Saving"
                onClick={() => void save()}
              />
            </div>
          </div>
        </div>
      </div>
    </SettingsGroup>
  );
}
