import { useCallback, useRef, useState } from 'react';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { openHarnessConfiguration, setHarnessApiKey, setHarnessExecutablePath,
  startHarnessSignIn } from '../../../../platform/tauri/harness/configuration.js';

/** Configuration editing and saving are scoped to the agent that started the request. */
export function useManagedAgentConfiguration(
  selected: HarnessInventoryItem | null,
  applyInventory: (items: HarnessInventoryItem[]) => void,
  setError: (error: string | null) => void,
  beginConfigurationChange: (id: string) => Promise<() => void>,
  setSigningInHarness: (id: string | null) => void,
) {
  const [editingExecutable, setEditingExecutable] = useState<string | null>(null);
  const [executablePath, setExecutablePath] = useState('');
  const [editingApiKey, setEditingApiKey] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [savingTargets, setSavingTargets] = useState<Record<string, string>>({});
  const flights = useRef(new Set<string>());
  const selectedHarness = useRef(selected?.harnessId);
  selectedHarness.current = selected?.harnessId;

  const runConfiguration = useCallback(async (
    id: string, targetId: string, operation: () => Promise<void>, failure: string,
  ): Promise<void> => {
    if (flights.current.has(id)) return;
    flights.current.add(id);
    let finishChange: (() => void) | undefined;
    setSavingTargets(current => ({ ...current, [id]: targetId }));
    try {
      finishChange = await beginConfigurationChange(id);
      await operation();
      if (selectedHarness.current === id) setError(null);
    } catch {
      if (selectedHarness.current === id) setError(failure);
    } finally {
      finishChange?.();
      flights.current.delete(id);
      setSavingTargets(current => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
  }, [beginConfigurationChange, setError]);

  const openConfiguration = useCallback(async (targetId: string): Promise<void> => {
    if (!selected) return;
    await runConfiguration(selected.harnessId, targetId,
      () => openHarnessConfiguration(selected.harnessId, targetId),
      'Could not open this agent configuration. Try again.');
  }, [runConfiguration, selected]);

  const saveExecutable = useCallback(async (targetId: string, useSystemPath = false): Promise<void> => {
    if (!selected) return;
    const trimmed = executablePath.trim();
    if (!useSystemPath && !trimmed) {
      setError('Enter the absolute path to the agent executable.');
      return;
    }
    await runConfiguration(selected.harnessId, targetId, async () => {
      const result = await setHarnessExecutablePath(selected.harnessId, targetId, useSystemPath ? null : trimmed);
      applyInventory(result.items);
      if (selectedHarness.current === selected.harnessId) {
        setEditingExecutable(null);
        setExecutablePath('');
      }
    }, 'Could not update this agent executable. Check the path and try again.');
  }, [applyInventory, executablePath, runConfiguration, selected, setError]);

  const saveApiKey = useCallback(async (targetId: string, remove = false): Promise<void> => {
    if (!selected) return;
    const trimmed = apiKey.trim();
    if (!remove && !trimmed) {
      setError('Enter an API key.');
      return;
    }
    await runConfiguration(selected.harnessId, targetId, async () => {
      applyInventory((await setHarnessApiKey(selected.harnessId, targetId, remove ? null : trimmed)).items);
      if (selectedHarness.current === selected.harnessId) {
        setEditingApiKey(null);
        setApiKey('');
      }
    }, 'Could not update this agent API key. Try again.');
  }, [apiKey, applyInventory, runConfiguration, selected, setError]);

  const startSignIn = useCallback(async (targetId: string): Promise<void> => {
    if (!selected) return;
    await runConfiguration(selected.harnessId, targetId, async () => {
      await startHarnessSignIn(selected.harnessId, targetId);
      if (selectedHarness.current === selected.harnessId) setSigningInHarness(selected.harnessId);
    }, `Could not open sign-in for ${selected.displayName}. Try again.`);
  }, [runConfiguration, selected, setSigningInHarness]);

  const resetEditors = useCallback(() => {
    setEditingExecutable(null); setEditingApiKey(null); setExecutablePath(''); setApiKey('');
  }, []);
  return {
    editingExecutable, executablePath, editingApiKey, apiKey,
    savingTarget: selected ? savingTargets[selected.harnessId] ?? null : null,
    setExecutablePath, setApiKey, openConfiguration, saveExecutable, saveApiKey, startSignIn, resetEditors,
    toggleExecutable: (id: string) => {
      setEditingExecutable(current => current === id ? null : id); setExecutablePath('');
    },
    toggleApiKey: (id: string) => {
      setEditingApiKey(current => current === id ? null : id); setApiKey('');
    },
  };
}
