/**
 * Terminal agents in Settings: a list section, a detail view, and the editor
 * for a person's own coding CLI.
 *
 * Design PRD: `planning/design-prd/2026-09-07-chat-and-terminal-agents.md`.
 *
 * Three decisions here are worth reading before changing anything:
 *
 * - **Readiness is text under the title; enablement is its own row.** They are
 *   unrelated axes. An earlier design put `[Disable] [Ready]` side by side in
 *   the title row, which conflated them and inverted the usual state-then-action
 *   reading order.
 * - **Curated launch facts are read-only.** Showing how an agent starts is what
 *   makes it trustworthy; letting it be edited would quietly turn a reviewed
 *   product entry into an arbitrary local command.
 * - **`Save` verifies.** It is the persistent primary action and runs the probe
 *   itself, so there is no state in which a saved agent was never proven to
 *   start. `Test` is an optional preflight, not a gate to get past.
 */
import { useCallback, useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import {
  openExternalUrl,
  removeTerminalAgent,
  saveTerminalAgent,
  setTerminalAgentEnabled,
  setTerminalAgentExecutable,
  testTerminalAgentDraft,
  type TerminalAgentCatalogItem,
  type TerminalAgentDraft,
} from '../shared/ipc.js';
import { BackGlyph, ChevronRightGlyph } from '../shared/icons.js';
import { agentStatusCopy } from './agent-readiness.js';
import { HarnessIcon } from './HarnessIcon.js';
import { revalidateTerminalAgents, useTerminalAgentCatalog } from './terminal-agent-catalog.js';
import { TERMINAL_AGENT_ERROR_PREFIX } from './editor/terminal-sessions.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
  SettingsStatus,
} from './settings/SettingsPrimitives.js';
import { SettingsRowSkeleton } from '../shared/skeletons/index.js';

/** The reason code native namespaced into the error's `code`, if present. */
function nativeReason(failure: unknown): string | null {
  if (typeof failure !== 'object' || failure === null) return null;
  const code = (failure as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith(TERMINAL_AGENT_ERROR_PREFIX)
    ? code.slice(TERMINAL_AGENT_ERROR_PREFIX.length)
    : null;
}

// ---------------------------------------------------------------------------
// Argument chips
// ---------------------------------------------------------------------------

/**
 * Split typed or pasted text into literal argv tokens.
 *
 * Whitespace is the only separator, and quoting is deliberately not honoured.
 * Pretending to be a shell parser here would be the beginning of becoming one,
 * and the whole safety story of this feature is that nothing parses a command
 * string. An argument that genuinely contains a space is made by editing a chip
 * directly, which is the rare case and correctly the slower one.
 */
function tokenize(text: string): string[] {
  return text.split(/\s+/).filter((token) => token.length > 0);
}

function ArgumentChips({
  label,
  tokens,
  onChange,
  disabled = false,
  helper,
}: {
  label: string;
  tokens: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  helper?: string;
}): React.JSX.Element {
  const [pending, setPending] = useState('');
  const inputId = `terminal-agent-args-${label.replace(/\s+/g, '-').toLowerCase()}`;

  const commit = (text: string): void => {
    const next = tokenize(text);
    if (next.length > 0) onChange([...tokens, ...next]);
    setPending('');
  };

  return (
    <div className="flex flex-col gap-1.5">
      <label className="type-hint normal-case tracking-normal text-muted-foreground" htmlFor={inputId}>
        {label}
      </label>
      {tokens.length > 0 && (
        <ul className="flex flex-wrap items-center gap-1" aria-label={`${label}, ${tokens.length} in total`}>
          {tokens.map((token, index) => (
            // Index is the identity here on purpose: two identical arguments are
            // a legitimate command line, and position is what distinguishes them.
            // eslint-disable-next-line react/no-array-key
            <li key={`${token}-${index}`}>
              <span className="flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                <span className="max-w-[18rem] truncate">{token}</span>
                <button
                  type="button"
                  aria-label={`Remove argument ${token}`}
                  disabled={disabled}
                  onClick={() => onChange(tokens.filter((_, position) => position !== index))}
                  className="text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
                >
                  ×
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <SettingsInput
        id={inputId}
        value={pending}
        onChange={(value) => {
          // Committing on the space keypress would fight autocomplete and IME
          // composition. Watching for a trailing space is equivalent and calmer.
          if (/\s$/.test(value)) commit(value);
          else setPending(value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit(pending);
          }
          if (event.key === 'Backspace' && pending === '' && tokens.length > 0) {
            // Reopen the last chip for editing rather than deleting it outright.
            event.preventDefault();
            setPending(tokens[tokens.length - 1] ?? '');
            onChange(tokens.slice(0, -1));
          }
        }}
        onBlur={() => commit(pending)}
        placeholder="type or paste arguments"
        disabled={disabled}
        mono
      />
      {helper && (
        <p className="type-hint normal-case tracking-normal text-muted-foreground">{helper}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Custom agent editor
// ---------------------------------------------------------------------------

interface DraftState {
  label: string;
  description: string;
  program: string;
  launchArgs: string[];
  probeArgs: string[];
  enabled: boolean;
}

const NEW_DRAFT: DraftState = {
  label: '',
  description: '',
  program: '',
  launchArgs: [],
  probeArgs: ['--version'],
  enabled: true,
};

function toDraft(state: DraftState): TerminalAgentDraft {
  return {
    label: state.label.trim(),
    description: state.description.trim() === '' ? null : state.description.trim(),
    program: state.program.trim(),
    launchArgs: state.launchArgs,
    probeArgs: state.probeArgs,
    enabled: state.enabled,
  };
}

function CustomAgentEditor({
  title,
  initial,
  agentId,
  onDone,
  onCancel,
  onRemove,
}: {
  title: string;
  initial: DraftState;
  agentId?: string;
  onDone: () => void;
  onCancel: () => void;
  onRemove?: () => void;
}): React.JSX.Element {
  const [state, setState] = useState<DraftState>(initial);
  const [busy, setBusy] = useState<'saving' | 'testing' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<string | null>(null);

  const patch = (next: Partial<DraftState>): void => {
    setState((current) => ({ ...current, ...next }));
    // Any change invalidates the previous result: it described a different
    // configuration, and leaving it up would be a false reassurance.
    setTested(null);
    setError(null);
  };

  const complete = state.label.trim() !== '' && state.program.trim() !== '' && state.probeArgs.length > 0;

  const failureCopy = (reason: string | null | undefined): string =>
    agentStatusCopy(state.label.trim() || 'This agent', 'error', (reason ?? 'internal') as never).sentence;

  const test = async (): Promise<void> => {
    setBusy('testing');
    setError(null);
    try {
      const result = await testTerminalAgentDraft(toDraft(state));
      if (result.verified) setTested(result.version ? `Configuration verified. Version ${result.version}.` : 'Configuration verified.');
      else setError(failureCopy(result.reason));
    } catch {
      setError('The check could not be run. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const save = async (): Promise<void> => {
    setBusy('saving');
    setError(null);
    try {
      await saveTerminalAgent(toDraft(state), agentId);
      revalidateTerminalAgents();
      onDone();
    } catch (failure) {
      // Native ran the probe inside the save and refused to persist anything.
      // The fields stay exactly as they were so nothing has to be retyped.
      setError(failureCopy(nativeReason(failure)));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <SettingsGroup title={title} labelledBy="terminal-agent-editor-heading">
        <SettingsRow title="Label" description="How this agent appears in Exec.">
          <SettingsInput
            id="terminal-agent-label"
            value={state.label}
            onChange={(value) => patch({ label: value })}
            placeholder="My coding agent"
          />
        </SettingsRow>
        <SettingsRow title="Description" description="Optional.">
          <SettingsInput
            id="terminal-agent-description"
            value={state.description}
            onChange={(value) => patch({ description: value })}
            placeholder="Internal repository assistant"
          />
        </SettingsRow>
        <SettingsRow
          title="Executable"
          description="The full path to the program Exec should run."
        >
          <SettingsInput
            id="terminal-agent-program"
            value={state.program}
            onChange={(value) => patch({ program: value })}
            placeholder="/usr/local/bin/my-agent"
            mono
          />
        </SettingsRow>
        <SettingsRow title="Arguments" description="Passed to the agent when it starts.">
          <ArgumentChips
            label="Arguments"
            tokens={state.launchArgs}
            onChange={(next) => patch({ launchArgs: next })}
            disabled={busy !== null}
            helper="These are passed to the agent exactly as written. Exec does not run shell commands."
          />
        </SettingsRow>
        <SettingsRow
          title="Check arguments"
          description="Runs only this check. It does not open the agent."
        >
          <ArgumentChips
            label="Check arguments"
            tokens={state.probeArgs}
            onChange={(next) => patch({ probeArgs: next })}
            disabled={busy !== null}
          />
        </SettingsRow>
        <SettingsRow
          title="Enabled"
          description="Show this agent in the workspace menu."
          control={(
            <SettingsButton
              label={state.enabled ? 'On' : 'Off'}
              variant={state.enabled ? 'primary' : 'secondary'}
              onClick={() => patch({ enabled: !state.enabled })}
            />
          )}
        />
      </SettingsGroup>

      {error && <SettingsError message={error} />}
      {tested && (
        <p className="mt-2 type-hint normal-case tracking-normal text-muted-foreground" role="status">
          {tested}
        </p>
      )}

      <div className="mt-3 flex items-center gap-1.5">
        <SettingsButton label="Cancel" variant="quiet" onClick={onCancel} />
        <SettingsButton
          label="Test"
          busy={busy === 'testing'}
          busyLabel="Testing"
          disabled={!complete || busy !== null}
          onClick={() => void test()}
        />
        <SettingsButton
          label="Save"
          variant="primary"
          busy={busy === 'saving'}
          busyLabel="Saving"
          disabled={!complete || busy !== null}
          onClick={() => void save()}
        />
        {onRemove && (
          <span className="ml-auto">
            <SettingsButton label="Remove agent" variant="danger" onClick={onRemove} />
          </span>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

function CuratedDetail({
  agent,
  onChanged,
}: {
  agent: TerminalAgentCatalogItem;
  onChanged: () => void;
}): React.JSX.Element {
  const status = agentStatusCopy(agent.displayName, agent.readiness, agent.reason);
  const [editingPath, setEditingPath] = useState(false);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const savePath = async (clear: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await setTerminalAgentExecutable(agent.id, clear ? null : path.trim());
      setEditingPath(false);
      setPath('');
      revalidateTerminalAgents();
      onChanged();
    } catch {
      setError('That file could not be used. Choose the program and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && <SettingsError message={error} />}

      <SettingsGroup labelledBy="terminal-agent-status-heading">
        <SettingsRow
          title="Enabled"
          description="Show this agent in the workspace menu."
          control={(
            <SettingsButton
              label={agent.enabled ? 'On' : 'Off'}
              variant={agent.enabled ? 'primary' : 'secondary'}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void setTerminalAgentEnabled(agent.id, !agent.enabled)
                  .then(() => { revalidateTerminalAgents(); onChanged(); })
                  .catch(() => setError('That change could not be saved. Try again.'))
                  .finally(() => setBusy(false));
              }}
            />
          )}
        />
      </SettingsGroup>

      {/* Facts, not fields. This is what makes a curated agent trustworthy, and
          it is exactly why it must not be editable. */}
      <SettingsGroup title="Launch" labelledBy="terminal-agent-launch-heading">
        <SettingsRow title="Starts as" hint={agent.terminal.startsAs} />
        <SettingsRow title="Working directory" hint="Active repository" />
      </SettingsGroup>

      <SettingsGroup title="Setup" labelledBy="terminal-agent-setup-heading">
        {agent.installationUrl && (
          <SettingsRow
            title="Installation"
            description={`Official ${agent.displayName} documentation.`}
            control={(
              <SettingsButton
                label="Open"
                onClick={() => {
                  if (agent.installationUrl) void openExternalUrl(agent.installationUrl);
                }}
              />
            )}
          />
        )}
        <SettingsRow
          title="Executable"
          // The file name, not the path. Native withholds the directory because
          // a resolved executable routinely sits under a home directory, and
          // nothing in this view is improved by showing one.
          hint={agent.terminal.location ?? 'Not found on this computer'}
          control={(
            <SettingsButton
              label="Choose"
              disabled={busy}
              onClick={() => { setEditingPath((value) => !value); setPath(''); }}
            />
          )}
        >
          {editingPath && (
            <div className="flex items-center gap-1.5">
              <label className="sr-only" htmlFor="terminal-agent-path">Executable path</label>
              <SettingsInput
                id="terminal-agent-path"
                value={path}
                onChange={setPath}
                placeholder="/absolute/path/to/agent"
                mono
              />
              <SettingsButton
                label="Save"
                variant="primary"
                busy={busy}
                busyLabel="Saving"
                onClick={() => void savePath(false)}
              />
              <SettingsButton
                label="Use system path"
                variant="quiet"
                disabled={busy}
                onClick={() => void savePath(true)}
              />
            </div>
          )}
        </SettingsRow>
      </SettingsGroup>

      {status.sentence !== '' && (
        <p className="mt-3 type-hint normal-case tracking-normal text-muted-foreground">
          {status.sentence}
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Section
// ---------------------------------------------------------------------------

export function TerminalAgentSettings({
  filter,
  selectedId,
  onSelect,
}: {
  /** Shared filter text from the Agents page. */
  filter: string;
  /** The open Terminal agent, or null while the list is showing. */
  selectedId: string | null;
  onSelect: (agentId: string | null) => void;
}): React.JSX.Element {
  const { items, status } = useTerminalAgentCatalog();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) ?? null,
    [items, selectedId],
  );

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const matching = needle === ''
      ? items
      : items.filter((item) => item.displayName.toLowerCase().includes(needle));
    return [...matching].sort((left, right) => left.order - right.order);
  }, [filter, items]);

  const closeEditor = useCallback(() => {
    setAdding(false);
    setEditing(false);
    setConfirmRemove(false);
  }, []);

  if (adding) {
    return (
      <>
        <button
          type="button"
          aria-label="Back to terminal agents"
          onClick={closeEditor}
          className="mb-2 flex items-center gap-1 type-hint normal-case tracking-normal text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
        >
          <Icon icon={BackGlyph} size="xsm" color="inherit" />
          Terminal agents
        </button>
        <CustomAgentEditor
          title="Add terminal agent"
          initial={NEW_DRAFT}
          onDone={closeEditor}
          onCancel={closeEditor}
        />
      </>
    );
  }

  if (selected && editing && selected.source === 'custom') {
    return (
      <>
        <CustomAgentEditor
          title={selected.displayName}
          agentId={selected.id}
          initial={{
            label: selected.displayName,
            description: selected.description,
            program: selected.terminal.program ?? '',
            launchArgs: selected.terminal.launchArgs,
            probeArgs: selected.terminal.probeArgs,
            enabled: selected.enabled,
          }}
          onDone={closeEditor}
          onCancel={closeEditor}
          onRemove={() => setConfirmRemove(true)}
        />
        {confirmRemove && (
          <div className="mt-3 rounded-card border border-border p-3">
            <p className="type-caption text-foreground">{`Remove ${selected.displayName}?`}</p>
            <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
              Terminal tabs that are already open are not changed.
            </p>
            <div className="mt-2 flex items-center gap-1.5">
              <SettingsButton label="Cancel" variant="quiet" onClick={() => setConfirmRemove(false)} />
              <SettingsButton
                label="Remove agent"
                variant="danger"
                onClick={() => {
                  void removeTerminalAgent(selected.id).then(() => {
                    revalidateTerminalAgents();
                    closeEditor();
                    onSelect(null);
                  });
                }}
              />
            </div>
          </div>
        )}
      </>
    );
  }

  if (selected) {
    const detailStatus = agentStatusCopy(selected.displayName, selected.readiness, selected.reason);
    return (
      <>
        <button
          type="button"
          aria-label="Back to terminal agents"
          onClick={() => onSelect(null)}
          className="mb-2 flex items-center gap-1 type-hint normal-case tracking-normal text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
        >
          <Icon icon={BackGlyph} size="xsm" color="inherit" />
          Terminal agents
        </button>

        <div className="flex items-start gap-2.5 pb-3">
          <HarnessIcon harnessId={selected.icon} label="" />
          <div className="min-w-0 flex-1">
            <p className="truncate type-caption font-medium text-foreground">{selected.displayName}</p>
            {/* Status is a sentence under the title, where it is read, rather
                than a pill competing with an action button. */}
            <p className="type-hint normal-case tracking-normal text-muted-foreground">
              {detailStatus.sentence === ''
                ? selected.version
                  ? `Ready. Version ${selected.version}.`
                  : 'Ready.'
                : detailStatus.sentence}
            </p>
            <p className="type-hint normal-case tracking-normal text-muted-foreground">
              Opens the vendor&apos;s native interactive interface.
            </p>
          </div>
        </div>

        {selected.source === 'custom' ? (
          <div className="flex items-center gap-1.5">
            <SettingsButton label="Edit" variant="primary" onClick={() => setEditing(true)} />
          </div>
        ) : (
          <CuratedDetail agent={selected} onChanged={() => undefined} />
        )}
      </>
    );
  }

  return (
    <SettingsGroup
      title="Terminal agents"
      labelledBy="terminal-agents-heading"
      action={<SettingsButton label="Add terminal agent" onClick={() => setAdding(true)} />}
    >
      {status === 'loading' && visible.length === 0 ? (
        <SettingsRowSkeleton count={3} hasAvatar={true} />
      ) : visible.length === 0 ? (
        <SettingsEmpty
          title="No terminal agents match."
          description="Install a supported coding CLI, or add your own."
        />
      ) : (
        visible.map((item) => {
          const copy = agentStatusCopy(item.displayName, item.readiness, item.reason);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              // The accessible name carries experience and readiness so a
              // screen reader hears what a sighted user sees in one glance.
              aria-label={`${item.displayName}, Terminal agent, ${copy.label}`}
              className="group flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
            >
              <HarnessIcon harnessId={item.icon} label="" />
              <span className="min-w-0 flex-1">
                <span className="block truncate type-caption font-medium text-foreground">
                  {item.displayName}
                </span>
                <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">
                  {item.version ? `Version ${item.version}` : item.terminal.startsAs}
                </span>
              </span>
              <SettingsStatus
                label={copy.label}
                tone={item.readiness === 'ready' && item.enabled ? 'success' : 'neutral'}
              />
              <span aria-hidden="true" className="flex shrink-0 text-muted-foreground transition-[color,transform] duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
                <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
              </span>
            </button>
          );
        })
      )}
    </SettingsGroup>
  );
}
