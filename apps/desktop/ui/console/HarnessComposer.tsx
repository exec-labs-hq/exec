import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Spinner } from '@astryxdesign/core/Spinner';
import type {
  HarnessCommand,
  HarnessInventoryItem,
  HarnessModel,
  SessionReadyResult,
} from '../../../../packages/core/src/harness-host/protocol.js';
import { getHarnessInventory } from '../shared/ipc.js';
import { ChevronDownGlyph, EndGlyph, FolderGlyph, RunGlyph, SearchGlyph, VoiceModeGlyph } from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';

interface RepositoryOption {
  id: string;
  name: string;
}

interface HarnessComposerProps {
  layout?: 'home' | 'docked';
  placeholder?: string;
  activeHarnessId: string | null;
  activeModelId: string | null;
  activeConversationId: string | null;
  isWorking: boolean;
  isUnavailable: boolean;
  onLoadModels: (harnessId: string) => Promise<HarnessModel[]>;
  onEnsureSession: (harnessId: string, modelId: string | null) => Promise<SessionReadyResult>;
  onSubmitText: (text: string, ready: SessionReadyResult) => Promise<void>;
  onInvokeCommand: (
    conversationId: string,
    commandId: string,
    commandSlash: string,
    argumentText: string | null,
  ) => Promise<void>;
  onInterrupt: (conversationId: string) => Promise<void>;
  onSelectionChange?: (harnessId: string | null, modelId: string | null) => void;
  onEnterVoice?: () => void;
  onOpenAgentSettings: () => void;
  repositoryOptions?: RepositoryOption[];
  selectedRepositoryId?: string | null;
  onRepositoryChange?: (repositoryId: string | null) => void;
}

const EXPANDED_INPUT_HEIGHT = 'min(110px, 12vh)';

const toolButton =
  'flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-muted-foreground outline-none ' +
  'transition-[background,color] duration-(--duration-fast) hover:bg-muted hover:text-foreground ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent';

function defaultModel(item: HarnessInventoryItem | null): string | null {
  return item?.models.find((model) => model.isDefault)?.id ?? item?.models[0]?.id ?? null;
}

function commandMatch(commands: HarnessCommand[], text: string): HarnessCommand[] {
  // Extract just the command part (before any space)
  const parts = text.slice(1).split(/\s+/);
  const commandQuery = parts[0]?.toLowerCase() ?? '';
  const hasArgument = parts.length > 1 || text.endsWith(' ');

  // If user is typing an argument, hide the palette
  if (hasArgument) return [];

  // Filter commands by partial match
  if (!commandQuery) return commands;
  return commands.filter((command) =>
    command.slash.slice(1).toLowerCase().includes(commandQuery)
      || command.title.toLowerCase().includes(commandQuery),
  );
}

export function HarnessComposer({
  layout = 'docked',
  placeholder,
  activeHarnessId,
  activeModelId,
  activeConversationId,
  isWorking,
  isUnavailable,
  onLoadModels,
  onEnsureSession,
  onSubmitText,
  onInvokeCommand,
  onInterrupt,
  onSelectionChange,
  onEnterVoice,
  onOpenAgentSettings,
  repositoryOptions = [],
  selectedRepositoryId = null,
  onRepositoryChange,
}: HarnessComposerProps): React.JSX.Element {
  const [inventory, setInventory] = useState<HarnessInventoryItem[]>([]);
  const [harnessId, setHarnessId] = useState<string | null>(activeHarnessId);
  const [modelId, setModelId] = useState<string | null>(activeModelId);
  const [commands, setCommands] = useState<HarnessCommand[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [commandIndex, setCommandIndex] = useState(0);
  const [modelsByHarness, setModelsByHarness] = useState<Record<string, HarnessModel[]>>({});
  const [modelsLoadingFor, setModelsLoadingFor] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [picker, setPicker] = useState<'harness' | 'model' | 'repository' | null>(null);
  const [repositorySearch, setRepositorySearch] = useState('');
  const selectorRef = useRef<HTMLDivElement>(null);
  const selectedHarnessIdRef = useRef<string | null>(harnessId);
  selectedHarnessIdRef.current = harnessId;

  useEffect(() => {
    let cancelled = false;
    void getHarnessInventory().then((result) => {
      if (cancelled) return;
      // Only surface agents that are both installed/ready AND enabled by the
      // user. `enabled` is the desktop preference that decides whether a
      // ready agent appears in the composer; a ready-but-disabled agent is
      // "Installed, disabled" and must stay hidden here.
      const ready = result.items.filter((item) => item.readiness === 'ready' && item.enabled === true);
      setInventory(ready);
      setHarnessId((current) => current && ready.some((item) => item.harnessId === current) ? current : null);
    }).catch(() => {
      if (!cancelled) setInventory([]);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (activeHarnessId) setHarnessId(activeHarnessId);
    if (activeModelId) setModelId(activeModelId);
  }, [activeHarnessId, activeModelId]);

  // Commands are session-scoped. Clear the previous conversation's discovery
  // data when tabs switch so a slash command is always resolved for the chat
  // the person is currently viewing.
  useEffect(() => {
    setCommands([]);
  }, [activeConversationId]);

  useEffect(() => {
    if (!picker) return;

    const closeWhenOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !selectorRef.current?.contains(event.target)) setPicker(null);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPicker(null);
    };

    document.addEventListener('pointerdown', closeWhenOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeWhenOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [picker]);

  const harness = inventory.find((item) => item.harnessId === harnessId) ?? null;
  const selectedModel = modelId ?? defaultModel(harness);
  const models = harnessId ? modelsByHarness[harnessId] ?? harness?.models ?? [] : [];

  const loadModels = (nextHarnessId: string): void => {
    const next = inventory.find((item) => item.harnessId === nextHarnessId);
    if (!next
      || next.capabilities.modelSelection === 'none'
      || next.capabilities.modelSelection === 'native_default_only'
      || modelsByHarness[nextHarnessId] !== undefined) return;
    setModelsLoadingFor(nextHarnessId);
    void onLoadModels(nextHarnessId)
      .then((loaded) => {
        setModelsByHarness((current) => ({ ...current, [nextHarnessId]: loaded }));
        if (selectedHarnessIdRef.current === nextHarnessId) {
          setModelId((current) => current ?? loaded.find((model) => model.isDefault)?.id ?? loaded[0]?.id ?? null);
        }
      })
      .catch(() => {
        // Leave failures uncached so selecting the harness again retries its catalog.
      })
      .finally(() => {
        setModelsLoadingFor((current) => current === nextHarnessId ? null : current);
      });
  };

  useEffect(() => {
    if (harnessId) loadModels(harnessId);
  }, [harnessId, inventory]);

  useEffect(() => {
    onSelectionChange?.(harnessId, selectedModel);
  }, [harnessId, onSelectionChange, selectedModel]);

  // Check if harness supports command discovery
  const supportsCommandDiscovery = harness?.capabilities.commandDiscovery !== 'none';
  const supportsExecutableCommands = harness?.capabilities.executableCommands !== false;
  const isPassThroughMode = !supportsCommandDiscovery || !supportsExecutableCommands;

  const showCommandPalette = text.startsWith('/');
  const visibleCommands = showCommandPalette && !isPassThroughMode
    ? commandMatch(commands.filter((command) => command.executable), text)
    : [];

  // Reset command selection when visible commands change
  useEffect(() => {
    setCommandIndex(0);
  }, [visibleCommands.length, text]);

  const selectCommand = (command: HarnessCommand): void => {
    setText(`${command.slash}${command.argumentHint ? ' ' : ''}`);
    setCommandIndex(0);
  };

  const ensureSession = async (): Promise<SessionReadyResult | null> => {
    if (!harnessId || preparing || isUnavailable) return null;
    setPreparing(true);
    setCommandsLoading(true);
    try {
      const ready = await onEnsureSession(harnessId, selectedModel);
      setCommands(ready.commands);
      setModelsByHarness((current) => ({ ...current, [harnessId]: ready.models }));
      return ready;
    } finally {
      setPreparing(false);
      setCommandsLoading(false);
    }
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const value = text.trim();
    if (!value || submitting || !harnessId || isUnavailable) return;
    setSubmitting(true);
    try {
      // For harnesses WITH command discovery, try to execute as a known command
      if (value.startsWith('/') && !isPassThroughMode && commands.length > 0) {
        const [slash, ...argument] = value.split(/\s+/);
        const command = commands.find((candidate) => candidate.slash === slash);
        if (command?.executable) {
          const ready = await ensureSession();
          if (!ready) return;
          const currentCommand = ready.commands.find((candidate) => candidate.slash === slash);
          if (currentCommand?.executable) {
            await onInvokeCommand(
              ready.binding.sessionId,
              currentCommand.id,
              currentCommand.slash,
              argument.join(' ') || null,
            );
            setText('');
            return;
          }
        }
      }

      // For pass-through mode OR regular prompts:
      // Send the text as-is (including /commands) - the harness will interpret it
      const ready = await ensureSession();
      if (!ready) return;
      await onSubmitText(value, ready);
      setText('');
    } catch {
      // Preserve the draft so a transient harness failure is recoverable.
    } finally {
      setSubmitting(false);
    }
  };

  const chooseHarness = (nextHarnessId: string): void => {
    const next = inventory.find((item) => item.harnessId === nextHarnessId) ?? null;
    setHarnessId(nextHarnessId);
    setModelId(defaultModel(next));
    setCommands([]);
    setPicker(null);
  };

  const chooseModel = (nextModelId: string | null): void => {
    setModelId(nextModelId);
    setCommands([]);
    setPicker(null);
  };

  const handleTextChange = (next: string): void => {
    setText(next);
    // Only fetch commands for harnesses that support command discovery
    if (next.startsWith('/') && !isPassThroughMode && commands.length === 0) {
      void ensureSession();
    }
  };

  const disabled = !harnessId || submitting || preparing || isUnavailable;
  const controlsExpanded = expanded || isWorking;
  const selectedModelLabel = useMemo(
    () => models.find((model) => model.id === selectedModel)?.displayName ?? 'Default model',
    [models, selectedModel],
  );
  const selectedRepository = repositoryOptions.find((repository) => repository.id === selectedRepositoryId) ?? null;
  const filteredRepositories = repositoryOptions.filter((repository) =>
    repository.name.toLowerCase().includes(repositorySearch.trim().toLowerCase()),
  );
  const showRepositorySelector = layout === 'home' && !!onRepositoryChange;
  const modelsLoading = modelsLoadingFor === harnessId;

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className={
        'relative flex w-full min-w-0 flex-col overflow-visible transition-[border-color,box-shadow] duration-(--duration-medium) ease-emphasized ' +
        (layout === 'home'
          ? 'rounded-card bg-card px-4'
          : 'rounded-t-2xl border border-b-0 border-border bg-card/90 shadow-panel backdrop-blur-xl focus-within:border-border-strong focus-within:shadow-floating')
      }
    >
      {/* Slash command palette */}
      {showCommandPalette && (
        <div className="absolute bottom-[calc(100%+8px)] left-0 right-0 max-h-64 overflow-y-auto rounded-card border border-border-strong bg-card shadow-floating">
          {isPassThroughMode ? (
            // Pass-through mode: show hint that command will be sent to harness
            <div className="px-3 py-2.5">
              <p className="type-caption text-foreground">
                Type your command and press Enter
              </p>
              <p className="mt-1 type-caption text-muted-foreground">
                {harness?.displayName ?? 'The agent'} will interpret it directly.
              </p>
            </div>
          ) : commandsLoading ? (
            // Loading state
            <div className="flex items-center gap-2 px-3 py-2.5">
              <Spinner size="sm" shade="subtle" />
              <span className="type-caption text-muted-foreground">Loading commands...</span>
            </div>
          ) : visibleCommands.length > 0 ? (
            // Command list
            <div role="listbox" aria-label="Commands">
              {visibleCommands.slice(0, 12).map((command, index) => (
                <button
                  key={command.id}
                  type="button"
                  role="option"
                  aria-selected={index === commandIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setCommandIndex(index)}
                  onClick={() => selectCommand(command)}
                  className={
                    'flex w-full items-center gap-3 px-3 py-2 text-left transition-colors duration-(--duration-fast) ' +
                    (index === commandIndex ? 'bg-muted' : 'hover:bg-muted')
                  }
                >
                  <span className="font-mono text-[12px] text-foreground">{command.slash}</span>
                  <span className="min-w-0 flex-1 truncate type-caption text-muted-foreground">
                    {command.description ?? command.title}
                  </span>
                  {command.argumentHint && (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground/70">
                      {command.argumentHint}
                    </span>
                  )}
                </button>
              ))}
            </div>
          ) : commands.length === 0 ? (
            // No commands loaded yet
            <div className="px-3 py-2.5">
              <p className="type-caption text-muted-foreground">Loading commands...</p>
            </div>
          ) : (
            // No matching commands
            <div className="px-3 py-2.5">
              <p className="type-caption text-muted-foreground">No matching commands</p>
            </div>
          )}
        </div>
      )}
      <div ref={selectorRef} className={`flex h-9 shrink-0 items-center gap-1 ${layout === 'home' ? 'px-0' : 'border-b border-border/70 px-3'}`}>
        {showRepositorySelector && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setPicker((current) => current === 'repository' ? null : 'repository')}
              className="flex h-6 max-w-[168px] items-center gap-1 rounded-sm px-1.5 type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
              aria-haspopup="listbox"
              aria-expanded={picker === 'repository'}
              aria-label={selectedRepository ? `Selected repository: ${selectedRepository.name}` : 'Choose repository'}
              title={selectedRepository?.name ?? 'Choose repository'}
            >
              <Icon icon={FolderGlyph} size="xsm" color="inherit" />
              <span className="truncate">{selectedRepository?.name ?? 'Repositories'}</span>
              <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
            </button>
            {picker === 'repository' && (
              <div role="listbox" aria-label="Choose repository" className="absolute bottom-[calc(100%+6px)] left-0 z-40 w-[280px] overflow-hidden rounded-card border border-border-strong bg-card p-1.5 shadow-floating">
                <label className="mb-1 flex h-8 items-center gap-1.5 rounded-sm px-2 text-muted-foreground">
                  <Icon icon={SearchGlyph} size="xsm" color="inherit" />
                  <input
                    value={repositorySearch}
                    onChange={(event) => setRepositorySearch(event.target.value)}
                    placeholder="Search repositories"
                    className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
                  />
                </label>
                <div className="max-h-[160px] overflow-y-auto py-0.5">
                  {filteredRepositories.length === 0 ? (
                    <p className="px-2 py-2 text-[12.5px] text-muted-foreground">No repositories found.</p>
                  ) : filteredRepositories.map((repository) => {
                    const selected = repository.id === selectedRepositoryId;
                    return (
                      <button
                        key={repository.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          onRepositoryChange(repository.id);
                          setPicker(null);
                          setRepositorySearch('');
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                      >
                        <Icon icon={FolderGlyph} size="xsm" color="secondary" />
                        <span className="min-w-0 flex-1 truncate">{repository.name}</span>
                        {selected && <span className="text-[14px] leading-none text-foreground">✓</span>}
                      </button>
                    );
                  })}
                </div>
                {selectedRepository && (
                  <div className="mt-1 border-t border-border pt-1">
                    <button
                      type="button"
                      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                      onClick={() => {
                        onRepositoryChange(null);
                        setPicker(null);
                        setRepositorySearch('');
                      }}
                    >
                      <Icon icon={EndGlyph} size="xsm" color="inherit" />
                      <span>Don't use a repository</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              if (inventory.length === 0) {
                onOpenAgentSettings();
                return;
              }
              setPicker((current) => current === 'harness' ? null : 'harness');
            }}
            className="flex h-6 max-w-[144px] items-center gap-1 rounded-sm px-1.5 type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
            aria-haspopup="listbox"
            aria-expanded={picker === 'harness'}
            aria-label={harness ? `Selected agent: ${harness.displayName}` : 'Choose coding agent'}
            title={harness?.displayName ?? 'Choose coding agent'}
          >
            {harness ? <><HarnessIcon harnessId={harness.harnessId} label="" /><span className="truncate">{harness.displayName}</span></> : <span className="truncate">{inventory.length > 0 ? 'Choose agent' : 'Connect an agent'}</span>}
            <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
          </button>
          {picker === 'harness' && (
            <div role="listbox" aria-label="Choose coding agent" className="absolute bottom-[calc(100%+6px)] left-0 z-40 max-h-52 w-60 overflow-y-auto rounded-card border border-border-strong bg-card p-1 shadow-floating">
              {inventory.map((item) => (
                <button key={item.harnessId} type="button" role="option" aria-selected={item.harnessId === harnessId} onClick={() => chooseHarness(item.harnessId)} className={'flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (item.harnessId === harnessId ? 'bg-muted text-foreground' : 'text-foreground')}>
                  <HarnessIcon harnessId={item.harnessId} label="" />
                  <span className="min-w-0 flex-1 truncate">{item.displayName}</span>
                  {item.harnessId === harnessId && <span className="text-[11px] text-muted-foreground">Selected</span>}
                </button>
              ))}
              <div className="mt-1 border-t border-border px-1 pt-1">
                <button type="button" onClick={() => { setPicker(null); onOpenAgentSettings(); }} className="flex w-full rounded-sm px-2 py-1.5 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground">
                  Manage agents
                </button>
              </div>
            </div>
          )}
        </div>
        {harness
          && harness.capabilities.modelSelection !== 'none'
          && harness.capabilities.modelSelection !== 'native_default_only'
          && (modelsLoading || models.length > 0) && (
          <div className="relative">
            <button type="button" disabled={modelsLoading} onClick={() => setPicker((current) => current === 'model' ? null : 'model')} className="flex h-6 max-w-[132px] items-center gap-1 rounded-sm px-1.5 text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground disabled:cursor-wait disabled:opacity-70" aria-haspopup="listbox" aria-expanded={picker === 'model'}>
              {modelsLoading ? <Spinner size="sm" shade="subtle" /> : null}
              <span className="truncate">{modelsLoading ? 'Loading models' : selectedModelLabel}</span>
              <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
            </button>
            {picker === 'model' && (
              <div role="listbox" aria-label="Choose model" className="absolute bottom-[calc(100%+6px)] left-0 z-40 max-h-52 w-60 overflow-y-auto rounded-card border border-border-strong bg-card p-1 shadow-floating">
                {models.map((model) => (
                  <button key={model.id} type="button" role="option" aria-selected={model.id === selectedModel} onClick={() => chooseModel(model.id)} className={'flex h-7 w-full items-center rounded-sm px-2 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted ' + (model.id === selectedModel ? 'bg-muted text-foreground' : 'text-foreground')}>
                    <span className="min-w-0 flex-1 truncate">{model.displayName}</span>
                    {model.id === selectedModel && <span className="text-[11px] text-muted-foreground">Selected</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {harness?.tier === 'B' && (
          <span
            className="type-hint normal-case tracking-normal text-muted-foreground"
            title="Compatibility mode: this agent has a reduced native integration."
          >
            Compatibility mode
          </span>
        )}
      </div>
      <textarea
        rows={1}
        value={text}
        onChange={(event) => handleTextChange(event.target.value)}
        onFocus={() => setExpanded(true)}
        onBlur={() => { if (!text.trim()) setExpanded(false); }}
        onKeyDown={(event) => {
          // Handle command palette navigation
          if (showCommandPalette && visibleCommands.length > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setCommandIndex((i) => Math.min(i + 1, visibleCommands.length - 1));
              return;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setCommandIndex((i) => Math.max(i - 1, 0));
              return;
            }
            if (event.key === 'Tab') {
              event.preventDefault();
              const selected = visibleCommands[commandIndex];
              if (selected) selectCommand(selected);
              return;
            }
          }
          // Escape closes command palette
          if (event.key === 'Escape' && showCommandPalette) {
            event.preventDefault();
            setText('');
            return;
          }
          // Enter submits
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        placeholder={placeholder ?? (harness ? `Ask ${harness.displayName}, or type / for commands` : 'Choose an agent to start')}
        aria-label="Task for coding agent"
        style={expanded ? { height: EXPANDED_INPUT_HEIGHT } : undefined}
        className={'block w-full resize-none overflow-y-auto bg-transparent pt-3.5 text-[14.5px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/70 transition-[height,padding] duration-(--duration-medium) ease-emphasized ' + (layout === 'home' ? 'px-0' : 'px-4') + (expanded ? ' pb-2' : ' pb-3.5')}
      />
      <div className={'grid overflow-hidden transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized ' + (controlsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
        <div className="min-h-0 overflow-hidden">
          <div className={`flex items-center gap-1 pb-2 pt-1 ${layout === 'home' ? 'px-0' : 'px-2.5'}`}>
            <div className="ml-auto flex items-center gap-1">
              {onEnterVoice && (
                <button type="button" onClick={onEnterVoice} className={`${toolButton} h-8 w-8 justify-center`} aria-label="Switch to voice" title="Voice mode">
                  <Icon icon={VoiceModeGlyph} size="sm" color="inherit" />
                </button>
              )}
              {isWorking && activeConversationId ? (
                <button type="button" onClick={() => void onInterrupt(activeConversationId)} className="flex h-8 items-center justify-center rounded-sm bg-muted px-2 type-button text-foreground transition-[opacity,transform] duration-(--duration-fast) hover:bg-accent active:scale-95" aria-label="Cancel running task">
                  Cancel
                </button>
              ) : (
                <button type="submit" disabled={disabled || !text.trim()} className="flex h-8 w-8 items-center justify-center rounded-sm bg-agent text-primary-foreground shadow-control transition-[opacity,transform] duration-(--duration-fast) enabled:hover:brightness-110 enabled:active:scale-95 disabled:bg-muted disabled:text-muted-foreground" aria-label="Send task">
                  <Icon icon={RunGlyph} size="sm" color="inherit" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}
