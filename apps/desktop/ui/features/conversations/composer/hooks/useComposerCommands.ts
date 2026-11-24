import { useEffect, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';

import type { HarnessCommand, HarnessInventoryItem, SessionReadyResult } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { commandMatch } from '../model/selection.js';
import type { HarnessComposerProps } from '../model/contracts.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';

interface UseComposerCommandsOptions {
  activeConversationId: string | null;
  captureMode: boolean;
  harness: HarnessInventoryItem | null;
  harnessId: string | null;
  isUnavailable: boolean;
  modelId: string | null;
  onEnsureSession: HarnessComposerProps['onEnsureSession'];
  recordPreparedSession: (harnessId: string, models: HarnessInventoryItem['models']) => void;
  selectedModel: string | null;
  setText: Dispatch<SetStateAction<string>>;
  terminalAgent: TerminalPromptAgent | null;
  text: string;
}

/** Command discovery and session preparation for the current composer target. */
export function useComposerCommands({
  activeConversationId,
  captureMode,
  harness,
  harnessId,
  isUnavailable,
  modelId,
  onEnsureSession,
  recordPreparedSession,
  selectedModel,
  setText,
  terminalAgent,
  text,
}: UseComposerCommandsOptions) {
  const [commands, setCommands] = useState<HarnessCommand[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [commandIndex, setCommandIndex] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const preparingRef = useRef(false);
  const supportsCommandDiscovery = harness?.capabilities.commandDiscovery !== 'none';
  const supportsExecutableCommands = harness?.capabilities.executableCommands !== false;
  const isPassThroughMode = !supportsCommandDiscovery || !supportsExecutableCommands;
  const showCommandPalette = !captureMode && !terminalAgent && text.startsWith('/');
  const visibleCommands = showCommandPalette && !isPassThroughMode
    ? commandMatch(commands.filter((command) => command.executable), text)
    : [];

  useEffect(() => {
    setCommandIndex(0);
  }, [visibleCommands.length, text]);

  const clearCommands = (): void => setCommands([]);
  const ensureSession = async (): Promise<SessionReadyResult | null> => {
    if (!harnessId || preparingRef.current || isUnavailable) return null;
    preparingRef.current = true;
    setPreparing(true);
    setCommandsLoading(true);
    try {
      const ready = await onEnsureSession({
        conversationId: activeConversationId,
        harnessId,
        // A bound conversation owns its model, so only what the person actually
        // picked travels. An unbound draft needs a concrete model to start with.
        modelId: activeConversationId === null ? selectedModel : modelId,
      });
      setCommands(ready.commands);
      recordPreparedSession(harnessId, ready.models);
      // What was actually used, recorded once it is known to have worked. Home
      // has no worktree to read a model catalog in, so without this memory it
      // has nothing to show but "Choose model" on a machine that has been
      // sending to the same agent all week.
      return ready;
    } finally {
      preparingRef.current = false;
      setPreparing(false);
      setCommandsLoading(false);
    }
  };
  const selectCommand = (command: HarnessCommand): void => {
    setText(`${command.slash}${command.argumentHint ? ' ' : ''}`);
    setCommandIndex(0);
  };
  const handleCommandKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!showCommandPalette || visibleCommands.length === 0) return false;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setCommandIndex((current) => Math.min(current + 1, visibleCommands.length - 1));
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setCommandIndex((current) => Math.max(current - 1, 0));
      return true;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const selected = visibleCommands[commandIndex];
      if (selected) selectCommand(selected);
      return true;
    }
    return false;
  };
  const onTextChanged = (next: string, extractedPaths: boolean): void => {
    const startsCommand = extractedPaths ? next.trim().startsWith('/') : next.startsWith('/');
    if (!captureMode && !terminalAgent && startsCommand && !isPassThroughMode && commands.length === 0) {
      void ensureSession().catch(() => undefined);
    }
  };

  return {
    clearCommands,
    commandIndex,
    commands,
    commandsLoading,
    ensureSession,
    handleCommandKeyDown,
    isPassThroughMode,
    onTextChanged,
    preparing,
    selectCommand,
    setCommandIndex,
    showCommandPalette,
    visibleCommands,
  };
}
