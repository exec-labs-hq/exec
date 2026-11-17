import { useCallback, useRef, useState } from 'react';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { setHarnessEnabled, verifyHarnessConnection,
  type HarnessConnectionCheck } from '../../../../platform/tauri/harness/configuration.js';

type Pending = 'verify' | 'enable' | 'disable';

/** Each live result and pending operation belongs to one agent and configuration generation. */
export function useManagedAgentConnections(
  selected: HarnessInventoryItem | null,
  applyInventory: (items: HarnessInventoryItem[]) => void,
  setError: (error: string | null) => void,
) {
  const [connectionChecks, setConnectionChecks] = useState<Record<string, HarnessConnectionCheck>>({});
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const [signingInHarness, setSigningInHarness] = useState<string | null>(null);
  const generations = useRef(new Map<string, number>());
  const flights = useRef(new Set<string>());
  const mutations = useRef(new Map<string, number>());
  const enableCommits = useRef(new Map<string, Promise<void>>());
  const selectedId = useRef<string | null>(null);
  selectedId.current = selected?.harnessId ?? null;

  const invalidate = useCallback((id: string) => {
    generations.current.set(id, (generations.current.get(id) ?? 0) + 1);
    setConnectionChecks(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);

  const beginConfigurationChange = useCallback(async (id: string) => {
    invalidate(id);
    mutations.current.set(id, (mutations.current.get(id) ?? 0) + 1);
    // A save may invalidate a long ping immediately. Only the short enable
    // commit must finish before its configuration can actually be changed.
    await enableCommits.current.get(id);
    return () => {
      invalidate(id);
      const remaining = (mutations.current.get(id) ?? 1) - 1;
      if (remaining > 0) mutations.current.set(id, remaining);
      else mutations.current.delete(id);
    };
  }, [invalidate]);

  const finish = useCallback((id: string) => {
    flights.current.delete(id);
    setPending(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);

  const verifyConnection = useCallback(async (enableOnSuccess = false): Promise<void> => {
    if (!selected) return;
    const { harnessId: id, displayName } = selected;
    if (flights.current.has(id) || mutations.current.has(id)) return;
    flights.current.add(id);
    const generation = generations.current.get(id) ?? 0;
    const isCurrent = () => (generations.current.get(id) ?? 0) === generation;
    setPending(current => ({ ...current, [id]: enableOnSuccess ? 'enable' : 'verify' }));
    setError(null);
    try {
      const result = await verifyHarnessConnection(id, false);
      if (!isCurrent()) return;
      let inventory = result.inventory;
      if (enableOnSuccess && result.check.ok) {
        let releaseCommit!: () => void;
        const committing = new Promise<void>(resolve => { releaseCommit = resolve; });
        enableCommits.current.set(id, committing);
        try {
          inventory = await setHarnessEnabled(id, true);
        } catch {
          if (!isCurrent()) return;
          // The live check succeeded; a failed save cannot undo that evidence.
          applyInventory(result.inventory.items);
          setConnectionChecks(current => ({ ...current, [id]: result.check }));
          if (selectedId.current === id) {
            setError(`${displayName} passed the connection test, but Exec could not confirm it was enabled. Try again.`);
          }
          return;
        } finally {
          enableCommits.current.delete(id);
          releaseCommit();
        }
        if (!isCurrent()) return;
      }
      applyInventory(inventory.items);
      setConnectionChecks(current => ({ ...current, [id]: result.check }));
    } catch {
      if (!isCurrent()) return;
      setConnectionChecks(current => ({ ...current, [id]: {
        harnessId: id, status: 'unavailable', ok: false,
        headline: `Could not verify ${displayName} right now`,
        message: `Exec couldn't complete a live connection check for ${displayName}. Try again in a moment, or restart Exec if you just updated it.`,
        suggestedAction: 'retry', latencyMs: 0, checkedAtMs: Date.now(),
      } }));
    } finally {
      if (isCurrent()) setSigningInHarness(current => current === id ? null : current);
      finish(id);
    }
  }, [applyInventory, finish, selected, setError]);

  const updateEnablement = useCallback(async (enabled: boolean): Promise<void> => {
    if (!selected) return;
    if (enabled) return verifyConnection(true);
    const id = selected.harnessId;
    if (flights.current.has(id) || mutations.current.has(id)) return;
    flights.current.add(id);
    setPending(current => ({ ...current, [id]: 'disable' }));
    invalidate(id);
    try {
      applyInventory((await setHarnessEnabled(id, false)).items);
      setError(null);
    } catch {
      setError('Could not disable this coding agent. Try again.');
    } finally {
      finish(id);
    }
  }, [applyInventory, finish, invalidate, selected, setError, verifyConnection]);

  const operation = selected ? pending[selected.harnessId] : undefined;
  return {
    connectionChecks, verifyConnection, updateEnablement, beginConfigurationChange,
    verifying: operation === 'verify' || operation === 'enable',
    savingEnablement: operation === 'enable' || operation === 'disable',
    signingInHarness, setSigningInHarness,
  };
}
