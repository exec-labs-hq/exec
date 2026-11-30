import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readAgentInstructions, saveAgentInstructions, type StudioInstructionsScope } from '../api/agent-instructions.js';
import { instructionsErrorCopy, instructionsTooLong } from '../model/instructions-copy.js';

export type InstructionsPhase = 'loading' | 'ready' | 'failed';

export interface AgentInstructionsEditor {
  phase: InstructionsPhase;
  draft: string;
  setDraft: (next: string) => void;
  dirty: boolean;
  tooLong: boolean;
  saving: boolean;
  conflict: boolean;
  error: string | null;
  loadError: string | null;
  reload: () => Promise<void>;
  refreshSha256KeepDraft: () => Promise<void>;
  clearError: () => void;
  /** Resolves true when the files were written, so the caller can close. */
  save: () => Promise<boolean>;
}

/**
 * Loads one folder's instructions and saves them, within `limit` bytes. A result for a folder the editor has
 * left is dropped. `scope` names a saved canvas or video inside the thread's folder.
 */
export function useAgentInstructions(threadId: string, scope: StudioInstructionsScope | undefined, limit: number): AgentInstructionsEditor {
  // Callers pass a fresh object each render, so the effect keys on the two strings instead.
  const surface = scope?.surface;
  const slug = scope?.slug;
  const target = useMemo(() => (surface && slug ? { surface, slug } : undefined), [surface, slug]);
  const targetKey = `${threadId}\0${surface ?? ''}\0${slug ?? ''}`;
  const [seenTarget, setSeenTarget] = useState(targetKey);
  const [phase, setPhase] = useState<InstructionsPhase>('loading');
  const [baseline, setBaseline] = useState('');
  const [draft, setDraftState] = useState('');
  const [sha256, setSha256] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const epoch = useRef(0);

  if (seenTarget !== targetKey) {
    setSeenTarget(targetKey);
    setPhase('loading');
    setBaseline('');
    setDraftState('');
    setSha256(null);
    setSaving(false);
    setConflict(false);
    setError(null);
    setLoadError(null);
  }

  const reload = useCallback(async (): Promise<void> => {
    const mine = ++epoch.current;
    setPhase('loading');
    setBaseline('');
    setDraftState('');
    setSha256(null);
    setSaving(false);
    setConflict(false);
    setError(null);
    setLoadError(null);
    try {
      const loaded = await readAgentInstructions(threadId, target);
      if (epoch.current !== mine) return;
      setBaseline(loaded.content);
      setDraftState(loaded.content);
      setSha256(loaded.sha256 ?? null);
      setPhase('ready');
    } catch (cause: unknown) {
      if (epoch.current !== mine) return;
      const copy = instructionsErrorCopy(cause, 'load');
      setError(copy);
      setLoadError(copy);
      setPhase('failed');
    }
  }, [threadId, target]);

  useEffect(() => {
    void reload();
    return () => { epoch.current += 1; };
  }, [reload]);

  const refreshSha256KeepDraft = useCallback(async (): Promise<void> => {
    if (saving) return;
    const mine = ++epoch.current;
    try {
      const loaded = await readAgentInstructions(threadId, target);
      if (epoch.current !== mine) return;
      setBaseline(loaded.content);
      setSha256(loaded.sha256 ?? null);
      setConflict(false);
      setError(null);
      setLoadError(null);
      setPhase('ready');
    } catch (cause: unknown) {
      if (epoch.current !== mine) return;
      setConflict(false);
      setError(instructionsErrorCopy(cause, 'load'));
    }
  }, [saving, threadId, target]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const setDraft = useCallback((next: string) => {
    setDraftState(next);
    setConflict(false);
    setError(null);
  }, []);

  const tooLong = instructionsTooLong(draft, limit);
  const dirty = draft.trim() !== baseline.trim();
  const save = useCallback(async (): Promise<boolean> => {
    // The keyboard shortcut reaches here even while the Save button is off, so the guards live here too.
    if (saving || phase !== 'ready' || tooLong || !dirty) return false;
    const mine = epoch.current;
    setSaving(true);
    setConflict(false);
    setError(null);
    try {
      const saved = await saveAgentInstructions(threadId, draft, sha256, target);
      if (epoch.current !== mine) return false;
      setBaseline(saved.content);
      setDraftState(saved.content);
      setSha256(saved.sha256 ?? null);
      return true;
    } catch (cause: unknown) {
      if (epoch.current === mine) {
        const isConflict = typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'conflict';
        setConflict(isConflict);
        setError(instructionsErrorCopy(cause, 'save'));
      }
      return false;
    } finally {
      if (epoch.current === mine) setSaving(false);
    }
  }, [dirty, draft, phase, saving, sha256, threadId, target, tooLong]);

  return {
    phase,
    draft,
    setDraft,
    dirty,
    tooLong,
    saving,
    conflict,
    error,
    loadError,
    reload,
    refreshSha256KeepDraft,
    clearError,
    save,
  };
}
