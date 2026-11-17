import { useCallback, useEffect, useRef, useState } from 'react';
import { HARNESS_INSTALL_UNAVAILABLE, installHarness } from '../../../../platform/tauri/harness/configuration.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';

interface InstallTarget {
  id: string;
  installationUrl?: string | null;
}
type RefreshInstalled = (id: string, signal: AbortSignal) => Promise<boolean>;

const failureCode = (reason: unknown): unknown => typeof reason === 'object' && reason !== null
  ? (reason as { code?: unknown }).code : null;
const INSTALL_ERRORS: Readonly<Record<string, string>> = {
  harness_install_start_unconfirmed: 'Could not confirm the installer started. Check Terminal before trying again.',
  harness_install_download_failed: 'Could not download the vendor installer. Check your connection and try again.',
  harness_install_busy: 'Another agent install is opening. Try again shortly.',
  harness_install_terminal_denied: 'Allow Exec to control Terminal in System Settings > Privacy & Security > Automation, then try again.',
};
const without = (items: Readonly<Record<string, boolean>>, id: string): Record<string, boolean> => {
  const next = { ...items };
  delete next[id];
  return next;
};

/** Launching only opens Terminal. Discovery, never enablement, finishes checking. */
export function useAgentInstall(
  target: InstallTarget | null,
  refreshInstalled: RefreshInstalled,
  setError: (message: string | null) => void,
) {
  const [starting, setStarting] = useState<Record<string, boolean>>({});
  const [waiting, setWaiting] = useState<Record<string, boolean>>({});
  const flights = useRef(new Set<string>());
  const waitingIds = useRef(new Set<string>());
  const checks = useRef(new Map<string, AbortController>());
  const mounted = useRef(false);
  const selectedId = useRef(target?.id);
  const id = target?.id;
  const installationUrl = target?.installationUrl;

  useEffect(() => { selectedId.current = id; }, [id]);
  useEffect(() => {
    mounted.current = true;
    const liveChecks = checks.current;
    return () => {
      mounted.current = false;
      for (const check of liveChecks.values()) check.abort();
      liveChecks.clear();
    };
  }, []);
  const report = useCallback((agentId: string, message: string | null): void => {
    if (mounted.current && selectedId.current === agentId) setError(message);
  }, [setError]);

  const openGuide = useCallback(async (agentId: string, url: string): Promise<void> => {
    try { await openExternalUrl(url); }
    catch { report(agentId, 'Could not open the installation guide. Try again.'); }
  }, [report]);

  const installAgent = useCallback(async (): Promise<void> => {
    if (!id || flights.current.has(id) || waitingIds.current.has(id)) return;
    flights.current.add(id);
    setStarting(current => ({ ...current, [id]: true }));
    report(id, null);
    try {
      await installHarness(id);
      if (!mounted.current) return;
      waitingIds.current.add(id);
      setWaiting(current => ({ ...current, [id]: true }));
    } catch (reason) {
      if (!mounted.current || selectedId.current !== id) return;
      const code = failureCode(reason);
      if (code === HARNESS_INSTALL_UNAVAILABLE && installationUrl) await openGuide(id, installationUrl);
      else report(id, typeof code === 'string' && Object.hasOwn(INSTALL_ERRORS, code)
        ? INSTALL_ERRORS[code]! : 'Could not start the install. Try again.');
    } finally {
      flights.current.delete(id);
      if (mounted.current) setStarting(current => without(current, id));
    }
  }, [id, installationUrl, openGuide, report]);

  const recheck = useCallback(async (agentId: string): Promise<void> => {
    if (!waitingIds.current.has(agentId) || checks.current.has(agentId)) return;
    const check = new AbortController();
    checks.current.set(agentId, check);
    try {
      const installed = await refreshInstalled(agentId, check.signal);
      if (check.signal.aborted || !mounted.current) return;
      report(agentId, null);
      if (installed) {
        waitingIds.current.delete(agentId);
        setWaiting(current => without(current, agentId));
      }
    } catch {
      if (!check.signal.aborted) report(agentId, 'Could not check the installation. Try Check again.');
    } finally {
      if (checks.current.get(agentId) === check) checks.current.delete(agentId);
    }
  }, [refreshInstalled, report]);
  useEffect(() => {
    const onFocus = (): void => {
      for (const agentId of waitingIds.current) void recheck(agentId);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [recheck]);

  return {
    installingHarness: id && waiting[id] ? id : null,
    startingInstall: Boolean(id && starting[id]),
    installAgent,
    recheckInstall: useCallback(() => { if (id) void recheck(id); }, [id, recheck]),
    dismissInstall: useCallback(() => {
      if (!id) return;
      waitingIds.current.delete(id);
      checks.current.get(id)?.abort();
      checks.current.delete(id);
      setWaiting(current => without(current, id));
    }, [id]),
    openInstallationGuide: useCallback(async () => {
      if (id && installationUrl) await openGuide(id, installationUrl);
    }, [id, installationUrl, openGuide]),
  };
}
