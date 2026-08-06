import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import type { HarnessInventoryItem } from '../../../../packages/core/src/harness-host/protocol.js';
import {
  getHarnessInventory,
  openHarnessConfiguration,
  setHarnessApiKey,
  setHarnessExecutablePath,
  startHarnessSignIn,
} from '../shared/ipc.js';
import { CheckGlyph } from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';

function readinessCopy(item: HarnessInventoryItem): string {
  switch (item.readiness) {
    case 'ready':
      return 'Ready';
    case 'not_installed':
      return 'Not installed';
    case 'needs_sign_in':
      return 'Needs sign-in';
    case 'incompatible':
      return 'Update required';
    case 'error':
      return 'Unavailable';
  }
}

function targetAction(target: HarnessInventoryItem['configuration'][number]): string {
  switch (target.kind) {
    case 'api_key':
      return 'Add key';
    case 'executable_path':
      return 'Choose';
    case 'file':
      return 'Open';
    case 'sign_in':
      return 'Sign in';
    case 'native_command':
      return 'Open';
    case 'integration':
      return 'Set up';
  }
}

function targetState(target: HarnessInventoryItem['configuration'][number]): string {
  if (target.satisfied) return target.kind === 'file' ? 'Available' : 'Configured';
  return 'Needs setup';
}

function capabilitySummary(item: HarnessInventoryItem): string[] {
  const capabilities: string[] = [
    item.capabilities.persistentSessions ? 'Persistent sessions' : 'Task runs',
    'Streaming activity',
  ];
  if (item.capabilities.approvals !== 'none') capabilities.push('Native approvals');
  if (item.capabilities.executableCommands) capabilities.push('Native commands');
  if (item.capabilities.persistentSessions) capabilities.push('Resume');
  return capabilities;
}

export function AgentSettingsPage(): React.JSX.Element {
  const [inventory, setInventory] = useState<HarnessInventoryItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingExecutable, setEditingExecutable] = useState<string | null>(null);
  const [executablePath, setExecutablePath] = useState('');
  const [editingApiKey, setEditingApiKey] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [savingTarget, setSavingTarget] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    setLoading(true);
    try {
      const result = await getHarnessInventory();
      const items = result.items;
      setInventory(items);
      setSelectedId((current) => current && items.some((item) => item.harnessId === current)
        ? current
        : items[0]?.harnessId ?? null);
      setError(null);
    } catch {
      setError('Could not refresh coding agents. Try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const selected = useMemo(
    () => inventory.find((item) => item.harnessId === selectedId) ?? null,
    [inventory, selectedId],
  );

  const applyInventory = (items: HarnessInventoryItem[]): void => {
    setInventory(items);
    setSelectedId((current) => current && items.some((item) => item.harnessId === current)
      ? current
      : items[0]?.harnessId ?? null);
  };

  const openConfiguration = async (targetId: string): Promise<void> => {
    if (!selected) return;
    setSavingTarget(targetId);
    try {
      await openHarnessConfiguration(selected.harnessId, targetId);
      setError(null);
    } catch {
      setError('Could not open this agent configuration. Try again.');
    } finally {
      setSavingTarget(null);
    }
  };

  const saveExecutable = async (targetId: string, useSystemPath = false): Promise<void> => {
    if (!selected) return;
    const trimmedPath = executablePath.trim();
    if (!useSystemPath && !trimmedPath) {
      setError('Enter the absolute path to the agent executable.');
      return;
    }
    setSavingTarget(targetId);
    try {
      const result = await setHarnessExecutablePath(
        selected.harnessId,
        targetId,
        useSystemPath ? null : trimmedPath,
      );
      applyInventory(result.items);
      setEditingExecutable(null);
      setExecutablePath('');
      setError(null);
    } catch {
      setError('Could not update this agent executable. Check the path and try again.');
    } finally {
      setSavingTarget(null);
    }
  };

  const saveApiKey = async (targetId: string, remove = false): Promise<void> => {
    if (!selected) return;
    if (!remove && !apiKey.trim()) {
      setError('Enter an API key.');
      return;
    }
    setSavingTarget(targetId);
    try {
      const result = await setHarnessApiKey(
        selected.harnessId,
        targetId,
        remove ? null : apiKey.trim(),
      );
      applyInventory(result.items);
      setEditingApiKey(null);
      setApiKey('');
      setError(null);
    } catch {
      setError('Could not update this agent API key. Try again.');
    } finally {
      setSavingTarget(null);
    }
  };

  const startSignIn = async (targetId: string): Promise<void> => {
    if (!selected) return;
    setSavingTarget(targetId);
    try {
      await startHarnessSignIn(selected.harnessId, targetId);
      setError(null);
    } catch {
      setError('Could not start this agent sign-in. Try again.');
    } finally {
      setSavingTarget(null);
    }
  };

  return (
    <section className="mx-auto w-full max-w-[980px] px-6 py-6" aria-labelledby="agents-heading">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h1 id="agents-heading" className="type-display text-foreground">Agents</h1>
          <p className="mt-1 type-caption text-muted-foreground">
            Connect the coding tools you want to use in this workspace.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="rounded-sm border border-border px-3 py-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted disabled:cursor-wait disabled:text-muted-foreground"
        >
          {loading ? 'Refreshing' : 'Refresh'}
        </button>
      </div>

      {error && (
        <p className="mt-4 type-caption text-danger" role="alert">{error}</p>
      )}

      {inventory.length > 0 && (
        <div className="mt-7 border-b border-border" role="tablist" aria-label="Coding agents">
          <div className="flex min-w-max items-center gap-1 overflow-x-auto pb-px">
            {inventory.map((item) => {
              const active = item.harnessId === selectedId;
              return (
                <button
                  key={item.harnessId}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedId(item.harnessId)}
                  className={
                    'flex items-center gap-2 border-b-2 px-3 py-2 type-button transition-colors duration-(--duration-fast) ' +
                    (active
                      ? 'border-primary text-foreground'
                      : 'border-transparent text-muted-foreground hover:text-foreground')
                  }
                >
                  <HarnessIcon harnessId={item.harnessId} label="" />
                  {item.displayName}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!loading && inventory.length === 0 && !error && (
        <div className="mt-7 border-y border-border py-6">
          <p className="type-button text-foreground">No coding agents are available yet.</p>
          <p className="mt-1 type-caption text-muted-foreground">
            Install a supported coding tool, then refresh this page.
          </p>
        </div>
      )}

      {selected && (
        <div className="mt-6">
          <div className="flex items-start justify-between gap-6 border-b border-border pb-5">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-sm bg-muted">
                <HarnessIcon harnessId={selected.harnessId} label="" size="md" />
              </span>
              <div className="min-w-0">
                <h2 className="type-button text-foreground">{selected.displayName}</h2>
                <p className="mt-1 type-caption text-muted-foreground">
                  {selected.version ? `Version ${selected.version}` : 'Version unavailable'}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className={selected.readiness === 'ready' ? 'flex items-center gap-1.5 rounded-pill bg-success/10 px-2 py-1 type-hint normal-case tracking-normal text-success' : 'flex items-center gap-1.5 rounded-pill bg-act/10 px-2 py-1 type-hint normal-case tracking-normal text-act'}>
                {selected.readiness === 'ready' && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                {readinessCopy(selected)}
              </span>
            </div>
          </div>

          {selected.readinessDetail && (
            <p className="mt-3 type-caption text-muted-foreground">{selected.readinessDetail}</p>
          )}

          {selected.tier === 'B' && (
            <div className="mt-4 border-y border-border py-3">
              <p className="type-button text-foreground">Compatibility mode</p>
              <p className="mt-1 type-caption text-muted-foreground">
                Exec exposes only the controls it can safely support. Native settings and unsupported controls remain with {selected.displayName}.
              </p>
            </div>
          )}

          <div className="mt-6">
            <div className="flex items-center justify-between gap-4">
              <h3 className="type-hint">Configuration</h3>
              <p className="type-hint normal-case tracking-normal text-muted-foreground">Managed by {selected.displayName}</p>
            </div>
            <div className="mt-2 divide-y divide-border border-y border-border">
              {selected.configuration.map((target) => (
                <div key={target.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="type-button text-foreground">{target.title}</p>
                    {target.description && <p className="mt-0.5 type-caption text-muted-foreground">{target.description}</p>}
                    {target.detail && <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">{target.detail}</p>}
                  </div>
                  <div className="flex items-center justify-end gap-3">
                    <span className={target.satisfied ? 'text-success type-hint normal-case tracking-normal' : 'text-muted-foreground type-hint normal-case tracking-normal'}>
                      {targetState(target)}
                    </span>
                    {target.kind === 'file' ? (
                      <button
                        type="button"
                        disabled={savingTarget === target.id}
                        onClick={() => void openConfiguration(target.id)}
                        className="rounded-sm border border-border px-2.5 py-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted disabled:cursor-wait disabled:text-muted-foreground"
                      >
                        {savingTarget === target.id ? 'Opening' : targetAction(target)}
                      </button>
                    ) : target.kind === 'executable_path' ? (
                      <button
                        type="button"
                        disabled={savingTarget === target.id}
                        onClick={() => {
                          setEditingExecutable(editingExecutable === target.id ? null : target.id);
                          setExecutablePath('');
                        }}
                        className="rounded-sm border border-border px-2.5 py-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted disabled:cursor-wait disabled:text-muted-foreground"
                      >
                        {targetAction(target)}
                      </button>
                    ) : target.kind === 'api_key' ? (
                      <button
                        type="button"
                        disabled={savingTarget === target.id}
                        onClick={() => {
                          setEditingApiKey(editingApiKey === target.id ? null : target.id);
                          setApiKey('');
                        }}
                        className="rounded-sm border border-border px-2.5 py-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted disabled:cursor-wait disabled:text-muted-foreground"
                      >
                        {target.satisfied ? 'Manage' : targetAction(target)}
                      </button>
                    ) : target.kind === 'sign_in' ? (
                      <button
                        type="button"
                        disabled={savingTarget === target.id || target.satisfied}
                        onClick={() => void startSignIn(target.id)}
                        className="rounded-sm border border-border px-2.5 py-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted disabled:cursor-wait disabled:text-muted-foreground"
                      >
                        {target.satisfied ? 'Signed in' : savingTarget === target.id ? 'Starting' : targetAction(target)}
                      </button>
                    ) : (
                      <span className="type-hint normal-case tracking-normal text-muted-foreground">Managed by agent</span>
                    )}
                  </div>
                  {target.kind === 'executable_path' && editingExecutable === target.id && (
                    <div className="col-span-2 flex flex-wrap items-center gap-2 border-t border-border pt-3">
                      <label className="sr-only" htmlFor={`agent-executable-${target.id}`}>Executable path</label>
                      <input
                        id={`agent-executable-${target.id}`}
                        value={executablePath}
                        onChange={(event) => setExecutablePath(event.target.value)}
                        placeholder="/absolute/path/to/agent"
                        spellCheck={false}
                        className="min-w-0 flex-1 rounded-sm border border-border bg-background px-2.5 py-1.5 font-mono type-caption text-foreground outline-none placeholder:text-muted-foreground focus:border-primary"
                      />
                      <button
                        type="button"
                        disabled={savingTarget === target.id}
                        onClick={() => void saveExecutable(target.id)}
                        className="rounded-sm bg-primary px-2.5 py-1.5 type-button text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
                      >
                        {savingTarget === target.id ? 'Saving' : 'Save'}
                      </button>
                      <button
                        type="button"
                        disabled={savingTarget === target.id}
                        onClick={() => void saveExecutable(target.id, true)}
                        className="rounded-sm px-2.5 py-1.5 type-button text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:cursor-wait"
                      >
                        Use system path
                      </button>
                    </div>
                  )}
                  {target.kind === 'api_key' && editingApiKey === target.id && (
                    <div className="col-span-2 flex flex-wrap items-center gap-2 border-t border-border pt-3">
                      <label className="sr-only" htmlFor={`agent-api-key-${target.id}`}>API key</label>
                      <input
                        id={`agent-api-key-${target.id}`}
                        type="password"
                        value={apiKey}
                        onChange={(event) => setApiKey(event.target.value)}
                        autoComplete="off"
                        placeholder="Paste API key"
                        className="min-w-0 flex-1 rounded-sm border border-border bg-background px-2.5 py-1.5 font-mono type-caption text-foreground outline-none placeholder:text-muted-foreground focus:border-primary"
                      />
                      <button
                        type="button"
                        disabled={savingTarget === target.id}
                        onClick={() => void saveApiKey(target.id)}
                        className="rounded-sm bg-primary px-2.5 py-1.5 type-button text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
                      >
                        {savingTarget === target.id ? 'Saving' : 'Save'}
                      </button>
                      {target.satisfied && (
                        <button
                          type="button"
                          disabled={savingTarget === target.id}
                          onClick={() => void saveApiKey(target.id, true)}
                          className="rounded-sm px-2.5 py-1.5 type-button text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:cursor-wait"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="mt-6">
            <h3 className="type-hint">Supported in Exec</h3>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {capabilitySummary(selected).map((capability) => (
                <span key={capability} className="rounded-pill bg-muted px-2 py-1 type-hint normal-case tracking-normal text-muted-foreground">
                  {capability}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
