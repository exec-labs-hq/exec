import { useCallback, useEffect, useRef, useState } from 'react';

import type { HarnessInventoryItem } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { safeToastText } from '../../../components/toast.js';
import { createLogger } from '../../../platform/logging/index.js';
import { getHarnessInventory } from '../../../platform/tauri/harness/catalog.js';
import { installHarness, startHarnessSignIn, verifyHarnessConnection } from '../../../platform/tauri/harness/configuration.js';
import { resetReadyHarnesses } from '../../agents/public.js';
import { IDLE, installFailure, liveBusy, setupRows, setupSatisfied, type Entry } from '../model/agent-setup.js';

/** How often to look for an agent whose installer is running in Terminal. Runs only while one is. */
const WATCH_MS = 3_000;
/** Bound how long setup polls Terminal before offering retry and a way past the step. */
export const INSTALL_WAIT_TIMEOUT_MS = 60_000;

const log = createLogger('onboarding');

function hasNewlyReady(previous: readonly HarnessInventoryItem[], next: readonly HarnessInventoryItem[]): boolean {
  return next.some(
    (item) =>
      item.enabled &&
      item.readiness === 'ready' &&
      !previous.some((prev) => prev.harnessId === item.harnessId && prev.enabled && prev.readiness === 'ready'),
  );
}

/**
 * Install, sign in, and prove one coding agent works, for the few agents setup offers.
 * `active` keeps focus listeners, install polling, and timeout handles idle outside this step.
 */
export function useAgentSetup(active: boolean) {
  const [items, setItems] = useState<HarnessInventoryItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const mounted = useRef(true);
  const activeRef = useRef(active); activeRef.current = active;
  const itemsRef = useRef<HarnessInventoryItem[]>([]);
  const entriesRef = useRef<Record<string, Entry>>({}); entriesRef.current = entries;
  const revision = useRef(0);
  const inflight = useRef<{ rev: number; promise: Promise<void> } | null>(null);
  const hasLoadedOnce = useRef(false);
  const installTimers = useRef<Map<string, number>>(new Map());

  const clearTimer = useCallback((id: string): void => {
    const timer = installTimers.current.get(id);
    if (timer !== undefined) { window.clearTimeout(timer); installTimers.current.delete(id); }
  }, []);
  const clearAllTimers = useCallback((): void => {
    for (const timer of installTimers.current.values()) window.clearTimeout(timer);
    installTimers.current.clear();
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearAllTimers(); };
  }, [clearAllTimers]);

  const armInstallTimer = useCallback((id: string): void => {
    clearTimer(id);
    const timer = window.setTimeout(() => {
      installTimers.current.delete(id);
      if (!mounted.current) return;
      setEntries((current) => {
        const entry = current[id];
        if (entry?.busy !== 'waiting' || itemsRef.current.some((item) => item.harnessId === id && item.detected)) {
          return current;
        }
        return {
          ...current,
          [id]: { ...entry, busy: null, message: 'Still installing in Terminal? Come back when it finishes, or try again.' },
        };
      });
    }, INSTALL_WAIT_TIMEOUT_MS);
    installTimers.current.set(id, timer);
  }, [clearTimer]);

  const refresh = useCallback((): Promise<void> => {
    if (inflight.current && inflight.current.rev === revision.current) return inflight.current.promise;
    const startRev = revision.current;
    const promise = getHarnessInventory().then(
      (result) => {
        if (!mounted.current || revision.current !== startRev) return;
        hasLoadedOnce.current = true;
        setLoadFailed(false);
        for (const item of result.items) if (item.detected) clearTimer(item.harnessId);
        const newlyReady = hasNewlyReady(itemsRef.current, result.items);
        itemsRef.current = result.items;
        setItems(result.items);
        if (newlyReady) resetReadyHarnesses();
        setLoaded(true);
      },
      () => {
        if (!mounted.current || revision.current !== startRev || hasLoadedOnce.current) return;
        setLoadFailed(true);
        setLoaded(true);
      },
    ).finally(() => {
      if (inflight.current?.promise === promise) inflight.current = null;
    });
    inflight.current = { rev: startRev, promise };
    return promise;
  }, [clearTimer]);

  const merge = useCallback((fresh: readonly HarnessInventoryItem[]): boolean => {
    revision.current += 1;
    hasLoadedOnce.current = true;
    setLoadFailed(false);
    for (const item of fresh) if (item.detected) clearTimer(item.harnessId);
    const newlyReady = hasNewlyReady(itemsRef.current, fresh);
    const merged = [
      ...itemsRef.current.filter((item) => !fresh.some((next) => next.harnessId === item.harnessId)),
      ...fresh,
    ];
    itemsRef.current = merged;
    setItems(merged);
    return newlyReady;
  }, [clearTimer]);

  const patch = useCallback((id: string, next: Partial<Entry>): void => {
    if (mounted.current) setEntries((current) => ({ ...current, [id]: { ...(current[id] ?? IDLE), ...next } }));
  }, []);

  const rows = setupRows(items);
  const installing = active && rows.some((row) => row.phase === 'install' && entries[row.id]?.busy === 'waiting');
  useEffect(() => {
    if (!active) { clearAllTimers(); return undefined; }
    for (const row of setupRows(itemsRef.current)) {
      if (row.phase === 'install' && entriesRef.current[row.id]?.busy === 'waiting' && !installTimers.current.has(row.id)) {
        armInstallTimer(row.id);
      }
    }
    void refresh();
    const onFocus = (): void => { void refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [active, armInstallTimer, clearAllTimers, refresh]);
  useEffect(() => {
    if (!installing) return undefined;
    const timer = window.setInterval(() => { void refresh(); }, WATCH_MS);
    return () => window.clearInterval(timer);
  }, [installing, refresh]);

  const install = useCallback(async (id: string): Promise<void> => {
    clearTimer(id);
    patch(id, { busy: 'starting', message: null });
    try {
      await installHarness(id);
      if (!mounted.current) return;
      patch(id, { busy: 'waiting' });
      if (activeRef.current) armInstallTimer(id);
    } catch (reason) {
      patch(id, { busy: null, message: installFailure(reason) });
    }
  }, [armInstallTimer, clearTimer, patch]);

  const cancelInstall = useCallback((id: string): void => {
    clearTimer(id);
    patch(id, { busy: null, message: 'Install check stopped. Try again or continue.' });
  }, [clearTimer, patch]);

  const signIn = useCallback(async (id: string, targetId: string): Promise<void> => {
    patch(id, { busy: 'signing', message: null });
    try {
      await startHarnessSignIn(id, targetId);
      patch(id, { busy: null, message: 'Finish signing in, then come back and test it.' });
    } catch {
      patch(id, { busy: null, message: 'Could not open sign-in. Try again.' });
    }
  }, [patch]);

  const test = useCallback(async (id: string): Promise<void> => {
    patch(id, { busy: 'testing', message: null });
    try {
      const { check, inventory } = await verifyHarnessConnection(id, true);
      if (!mounted.current) return;
      const newlyReady = merge(inventory.items);
      if (check.ok || newlyReady) resetReadyHarnesses();
      if (!check.ok) log.warn('onboarding agent check failed', { code: 'unavailable' });
      const message = check.ok ? null : safeToastText(check.message ?? '', 'Could not verify this agent. Try again.');
      patch(id, { busy: null, check, message });
    } catch (error) {
      log.warn('onboarding agent check failed', { error, code: 'unavailable' });
      patch(id, { busy: null, message: 'Could not run the test. Try again.' });
    }
  }, [merge, patch]);

  return {
    rows, loaded, loadFailed, refresh,
    busy: (row: (typeof rows)[number]) => liveBusy(row, entries[row.id] ?? IDLE),
    entry: (id: string): Entry => entries[id] ?? IDLE,
    satisfied: setupSatisfied(rows, items, loadFailed),
    /** A failed attempt, so a person offline or blocked is not stuck on a required step. */
    failed: loadFailed || Object.values(entries).some((entry) => entry.message !== null),
    install, cancelInstall, signIn, test,
  };
}

export type AgentSetup = ReturnType<typeof useAgentSetup>;
