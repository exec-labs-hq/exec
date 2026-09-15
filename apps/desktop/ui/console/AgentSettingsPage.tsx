/**
 * Coding agents: a list, then one agent's detail.
 *
 * Two experiences share this page. Managed agents open an Exec conversation;
 * Terminal agents open the vendor's own CLI in a center tab. The split is
 * product vocabulary, not plumbing: see
 * `planning/features/2026-09-07-chat-and-terminal-agents.md`.
 *
 * The filter exists because custom Terminal agents make the catalog unbounded.
 * It did not exist while this page listed only a fixed set of integrations, and
 * that was the right call then.
 *
 * The previous layout stacked a second horizontal tab strip under the settings
 * tabs, so two tab rows competed for the same axis and a fifteen-agent inventory
 * scrolled sideways out of view. List to detail scales to any inventory size,
 * gives the detail pane the full column width, and keeps one agent's controls
 * uninterrupted by the other fourteen.
 *
 * The data layer is untouched by that change: every command, optimistic merge,
 * and error sentence below is the reviewed original.
 */
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import type { HarnessInventoryItem } from '../../../../packages/core/src/harness-host/protocol.js';
import {
  getHarnessInventory,
  openExternalUrl,
  openHarnessConfiguration,
  setHarnessEnabled,
  setHarnessApiKey,
  setHarnessExecutablePath,
  startHarnessSignIn,
} from '../shared/ipc.js';
import { BackGlyph, ChevronRightGlyph, CodeGlyph } from '../shared/icons.js';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import { SettingsRowSkeleton } from '../shared/skeletons/index.js';
import { HarnessIcon } from './HarnessIcon.js';
import { resetReadyHarnesses } from './harness-inventory.js';
import { TerminalAgentSettings } from './TerminalAgentSettings.js';
import { OrchestrationSettingsGroup } from './orchestration/OrchestrationSettingsGroup.js';
import { WorkerRolesSettingsGroup } from './SkillsSettingsPage.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsInput,
  SettingsRow,
  SettingsStatus,
  SettingsTokenList,
  type SettingsStatusTone,
} from './settings/SettingsPrimitives.js';

function readinessCopy(item: HarnessInventoryItem): string {
  switch (item.readiness) {
    case 'ready':
      return item.enabled ? 'Enabled' : 'Disabled';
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

/** Status label reflecting enablement and readiness without internal terms. */
function readinessLabel(item: HarnessInventoryItem): string {
  if (item.readiness === 'ready') {
    return item.enabled ? 'Enabled' : 'Disabled';
  }
  return readinessCopy(item);
}

function readinessTone(item: HarnessInventoryItem): SettingsStatusTone {
  if (item.readiness !== 'ready') return 'attention';
  return item.enabled ? 'success' : 'neutral';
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

function versionLine(item: HarnessInventoryItem): string {
  return item.version ? `Version ${item.version}` : 'Version unavailable';
}

export function AgentSettingsPage(): React.JSX.Element {
  const [inventory, setInventory] = useState<HarnessInventoryItem[]>([]);
  // `null` means the list is showing. Opening an agent is an explicit choice, so
  // the pane never guesses which of fifteen agents the user came for.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingExecutable, setEditingExecutable] = useState<string | null>(null);
  const [executablePath, setExecutablePath] = useState('');
  const [editingApiKey, setEditingApiKey] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [savingEnablement, setSavingEnablement] = useState(false);
  const [filter, setFilter] = useState('');
  /** The open Terminal agent, or null. Independent of the chat selection. */
  const [selectedTerminalId, setSelectedTerminalId] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    setLoading(true);
    try {
      const result = await getHarnessInventory();
      const items = result.items;
      setInventory(items);
      // Keep the open agent open across a refresh, and drop the selection only
      // when that agent genuinely left the inventory.
      setSelectedId((current) => (current && items.some((item) => item.harnessId === current) ? current : null));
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

  const visibleInventory = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (needle === '') return inventory;
    return inventory.filter((item) => item.displayName.toLowerCase().includes(needle));
  }, [filter, inventory]);

  const applyInventory = (items: HarnessInventoryItem[]): void => {
    // Enabling, disabling, or configuring an agent changes which agents a
    // composer may offer. Drop the shared cached answer so no prompt surface
    // paints the list this page just changed.
    resetReadyHarnesses();
    setInventory((current) => {
      const updates = new Map(items.map((item) => [item.harnessId, item]));
      const merged = current.map((item) => updates.get(item.harnessId) ?? item);
      for (const item of items) {
        if (!current.some((candidate) => candidate.harnessId === item.harnessId)) merged.push(item);
      }
      return merged;
    });
  };

  const updateEnablement = async (enabled: boolean): Promise<void> => {
    if (!selected) return;
    setSavingEnablement(true);
    try {
      const result = await setHarnessEnabled(selected.harnessId, enabled);
      applyInventory(result.items);
      setError(null);
    } catch {
      setError(enabled
        ? 'Finish setting up this coding agent, then try enabling it again.'
        : 'Could not disable this coding agent. Try again.');
    } finally {
      setSavingEnablement(false);
    }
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

  const openAgent = (harnessId: string): void => {
    setSelectedId(harnessId);
    setEditingExecutable(null);
    setEditingApiKey(null);
    setExecutablePath('');
    setApiKey('');
    setError(null);
  };

  if (selected) {
    return (
      <>
        <SettingsButton label="All agents" icon={BackGlyph} variant="quiet" onClick={() => setSelectedId(null)} />

        <div className="mt-3">
          <SettingsHeader
            id="agents-heading"
            title={selected.displayName}
            description={versionLine(selected)}
            leading={<HarnessIcon harnessId={selected.harnessId} label="" size="md" />}
            actions={(
              <>
                {!selected.detected && selected.installationUrl && (
                  <SettingsButton
                    label="Install"
                    onClick={() => {
                      if (selected.installationUrl) void openExternalUrl(selected.installationUrl);
                    }}
                  />
                )}
                {(selected.detected || selected.enabled === true) && (
                  <SettingsButton
                    label={selected.enabled ? 'Disable' : 'Enable'}
                    busy={savingEnablement}
                    busyLabel="Saving"
                    disabled={!selected.enabled && selected.readiness !== 'ready'}
                    variant={selected.enabled ? 'secondary' : 'primary'}
                    onClick={() => void updateEnablement(selected.enabled !== true)}
                  />
                )}
                <SettingsStatus
                  label={readinessLabel(selected)}
                  tone={readinessTone(selected)}
                />
              </>
            )}
          />
        </div>

        {error && <SettingsError message={error} />}

        {selected.readinessDetail && (
          <p className="mt-3 type-hint normal-case tracking-normal text-muted-foreground">{selected.readinessDetail}</p>
        )}

        <SettingsGroup title="Configuration" note={`Set up in ${selected.displayName}`} labelledBy="agent-configuration-heading">
          {selected.configuration.length === 0 ? (
            <SettingsEmpty
              title="Nothing to configure"
              description={`${selected.displayName} manages its own settings.`}
            />
          ) : selected.configuration.map((target) => (
            <SettingsRow
              key={target.id}
              title={target.title}
              description={target.description ?? null}
              hint={target.detail ?? null}
              control={(
                <>
                  <SettingsStatus label={targetState(target)} tone={target.satisfied ? 'success' : 'neutral'} />
                  {target.kind === 'file' ? (
                    <SettingsButton
                      label={targetAction(target)}
                      busy={savingTarget === target.id}
                      busyLabel="Opening"
                      onClick={() => void openConfiguration(target.id)}
                    />
                  ) : target.kind === 'executable_path' ? (
                    <SettingsButton
                      label={targetAction(target)}
                      disabled={savingTarget === target.id}
                      onClick={() => {
                        setEditingExecutable(editingExecutable === target.id ? null : target.id);
                        setExecutablePath('');
                      }}
                    />
                  ) : target.kind === 'api_key' ? (
                    <SettingsButton
                      label={target.satisfied ? 'Manage' : targetAction(target)}
                      disabled={savingTarget === target.id}
                      onClick={() => {
                        setEditingApiKey(editingApiKey === target.id ? null : target.id);
                        setApiKey('');
                      }}
                    />
                  ) : target.kind === 'sign_in' ? (
                    // An already-satisfied sign-in has no action left, and a
                    // disabled button reading "Signed in" only repeats the pill.
                    target.satisfied ? null : (
                      <SettingsButton
                        label={targetAction(target)}
                        busy={savingTarget === target.id}
                        busyLabel="Starting"
                        onClick={() => void startSignIn(target.id)}
                      />
                    )
                  ) : (
                    <span className="type-hint normal-case tracking-normal text-muted-foreground">Set up in the agent</span>
                  )}
                </>
              )}
            >
              {target.kind === 'executable_path' && editingExecutable === target.id && (
                <div className="flex items-center gap-1.5">
                  <label className="sr-only" htmlFor={`agent-executable-${target.id}`}>Executable path</label>
                  <SettingsInput
                    id={`agent-executable-${target.id}`}
                    value={executablePath}
                    onChange={setExecutablePath}
                    placeholder="/absolute/path/to/agent"
                    mono
                  />
                  <SettingsButton
                    label="Save"
                    variant="primary"
                    busy={savingTarget === target.id}
                    busyLabel="Saving"
                    onClick={() => void saveExecutable(target.id)}
                  />
                  <SettingsButton
                    label="Use system path"
                    variant="quiet"
                    disabled={savingTarget === target.id}
                    onClick={() => void saveExecutable(target.id, true)}
                  />
                </div>
              )}
              {target.kind === 'api_key' && editingApiKey === target.id && (
                <div className="flex items-center gap-1.5">
                  <label className="sr-only" htmlFor={`agent-api-key-${target.id}`}>API key</label>
                  <SettingsInput
                    id={`agent-api-key-${target.id}`}
                    type="password"
                    value={apiKey}
                    onChange={setApiKey}
                    placeholder="Paste API key"
                    autoComplete="off"
                    mono
                  />
                  <SettingsButton
                    label="Save"
                    variant="primary"
                    busy={savingTarget === target.id}
                    busyLabel="Saving"
                    onClick={() => void saveApiKey(target.id)}
                  />
                  {target.satisfied && (
                    <SettingsButton
                      label="Remove"
                      variant="danger"
                      disabled={savingTarget === target.id}
                      onClick={() => void saveApiKey(target.id, true)}
                    />
                  )}
                </div>
              )}
            </SettingsRow>
          ))}
        </SettingsGroup>

        {selected.tier === 'B' && (
          <SettingsGroup title="Compatibility" labelledBy="agent-compatibility-heading">
            <SettingsRow
              title="Compatibility mode"
              description={`Exec exposes only the controls it can safely support. Native settings and unsupported controls remain with ${selected.displayName}.`}
            />
          </SettingsGroup>
        )}

        <SettingsGroup title="Supported in Exec" labelledBy="agent-capabilities-heading">
          <SettingsTokenList items={capabilitySummary(selected)} />
        </SettingsGroup>
      </>
    );
  }

  // List to detail, one detail at a time. An open Terminal agent replaces the
  // list exactly as an open chat agent does above, rather than appearing below
  // fifteen rows the person has to scroll past to reach what they clicked.
  if (selectedTerminalId !== null) {
    return (
      <TerminalAgentSettings
        filter={filter}
        selectedId={selectedTerminalId}
        onSelect={setSelectedTerminalId}
      />
    );
  }

  return (
    <>
      <SettingsHeader
        id="agents-heading"
        title="Agents"
        description="Choose how coding tools open in Exec."
        icon={CodeGlyph}
        actions={(
          <SettingsButton
            label="Refresh"
            busy={loading}
            busyLabel="Refreshing"
            onClick={() => void refresh()}
          />
        )}
      />

      {error && <SettingsError message={error} />}

      <div className="mt-3">
        <label className="sr-only" htmlFor="agent-filter">Filter agents</label>
        <SettingsInput
          id="agent-filter"
          type="search"
          value={filter}
          onChange={setFilter}
          placeholder="Filter agents"
        />
      </div>

      <SettingsGroup title="Managed agents" labelledBy="chat-agents-heading">
        {loading && inventory.length === 0 ? (
          <SettingsRowSkeleton count={3} hasAvatar={true} />
        ) : inventory.length === 0 ? (
          <SettingsEmpty
            title="No coding agents are available yet."
            description="Install a supported coding tool, then refresh this page."
          />
        ) : visibleInventory.length === 0 ? (
          <SettingsEmpty
            title={`No managed agents match "${filter}".`}
            description="Clear the filter to see every agent."
          />
        ) : visibleInventory.map((item) => (
          <button
            key={item.harnessId}
            type="button"
            onClick={() => openAgent(item.harnessId)}
            className="group flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
          >
            <HarnessIcon harnessId={item.harnessId} label="" />
            <span className="min-w-0 flex-1">
              <span className="block truncate type-caption font-medium text-foreground">{item.displayName}</span>
              <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">{versionLine(item)}</span>
            </span>
            <SettingsStatus
              label={readinessLabel(item)}
              tone={readinessTone(item)}
            />
            <span aria-hidden="true" className="flex shrink-0 text-muted-foreground transition-[color,transform] duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
              <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
            </span>
          </button>
        ))}
      </SettingsGroup>

      <div className="pt-2">
        <TerminalAgentSettings
          filter={filter}
          selectedId={selectedTerminalId}
          onSelect={setSelectedTerminalId}
        />
      </div>

      <OrchestrationSettingsGroup />

      <WorkerRolesSettingsGroup />
    </>
  );
}
