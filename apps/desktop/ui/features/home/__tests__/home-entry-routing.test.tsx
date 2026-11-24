import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useHomeEntryFlow } from '../hooks/useHomeEntryFlow.js';

test('Home preserves Plan, Free flow, Loop setup and terminal routing with attachments', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const free = vi.fn(async () => false); const terminal = vi.fn(async () => true); const loop = vi.fn();
  const input: Parameters<typeof useHomeEntryFlow>[0] = {
    repositories: [{ id: 'repo', name: 'Exec' }], selectedRepositoryId: 'repo', selectedBotId: null, focusRequest: 0,
    homeAgent: { harnessId: 'codex', modelId: 'model' }, homeTerminalAgent: null,
    homeWorkMode: 'plan', terminalAgents: [], setHomeAgent: vi.fn(), setHomeRepositoryId: vi.fn(),
    setHomeTerminalAgent: vi.fn(), setHomeWorkMode: vi.fn(),
    onStartTerminalAgentFlow: terminal, onStartLoop: loop, onStartFreeFlow: free, onStartBotFlow: vi.fn(),
  };
  let entry!: ReturnType<typeof useHomeEntryFlow>;
  function Probe() { entry = useHomeEntryFlow(input); return null; }
  const pasted = [{ kind: 'pasted-text' as const, id: 'notes', name: 'Pasted text.txt' as const, text: 'Keep these notes.' }];
  await act(async () => root.render(<Probe />));
  try {
    await expect(entry.onCapture('Fix audio', 'plan', pasted, 'Fix audio')).resolves.toBe(false);
    expect(free).toHaveBeenLastCalledWith('repo', expect.stringContaining('Fix audio'), { harnessId: 'codex', modelId: 'model' }, pasted, 'Fix audio', expect.stringContaining('Keep these notes.'));
    await expect(entry.onCapture('Fix audio', 'free-flow', pasted, 'Fix audio')).resolves.toBe(false);
    expect(free).toHaveBeenLastCalledWith('repo', 'Fix audio', { harnessId: 'codex', modelId: 'model' }, pasted, 'Fix audio');
    const swarm = { enabled: true, applyToSession: vi.fn(async () => undefined) };
    await Reflect.apply(entry.onCapture, null, ['Split audio', 'free-flow', [], 'Split audio', swarm]);
    expect(free).toHaveBeenLastCalledWith('repo', 'Split audio', { harnessId: 'codex', modelId: 'model' }, [], 'Split audio', undefined, swarm);
    free.mockClear();
    entry.onCapture('Monitor builds', 'loop', pasted, 'Monitor builds');
    expect(loop).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'repo', goal: expect.stringContaining('Keep these notes.') }));
    expect(free).not.toHaveBeenCalled(); expect(terminal).not.toHaveBeenCalled();
    input.homeTerminalAgent = { id: 'terminal:codex', name: 'Codex', icon: 'codex', acceptsLaunchPrompt: true };
    await act(async () => root.render(<Probe />));
    await expect(entry.onCapture('Use terminal', 'plan', [], 'Use terminal')).resolves.toBe(true);
    expect(terminal).toHaveBeenCalledWith('repo', input.homeTerminalAgent, 'Use terminal');
    expect(free).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

test('with no project chosen Home sends the prompt to its bot and nowhere else', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const bot = vi.fn(async () => true); const free = vi.fn(); const terminal = vi.fn(); const loop = vi.fn();
  const input: Parameters<typeof useHomeEntryFlow>[0] = {
    repositories: [{ id: 'repo', name: 'Exec' }], selectedRepositoryId: null, selectedBotId: 'bot-1', focusRequest: 0,
    homeAgent: { harnessId: 'codex', modelId: 'model' }, homeTerminalAgent: null,
    homeWorkMode: 'plan', terminalAgents: [], setHomeAgent: vi.fn(), setHomeRepositoryId: vi.fn(),
    setHomeTerminalAgent: vi.fn(), setHomeWorkMode: vi.fn(),
    onStartTerminalAgentFlow: terminal, onStartLoop: loop, onStartFreeFlow: free, onStartBotFlow: bot,
  };
  let entry!: ReturnType<typeof useHomeEntryFlow>;
  function Probe() { entry = useHomeEntryFlow(input); return null; }
  await act(async () => root.render(<Probe />));
  try {
    expect(entry.selectedBotId).toBe('bot-1');
    await expect(entry.onCaptureBot?.({ text: 'Summarise this', attachments: [] })).resolves.toBe(true);
    expect(bot).toHaveBeenCalledWith('bot-1', { text: 'Summarise this', attachments: [] });
    expect(free).not.toHaveBeenCalled(); expect(terminal).not.toHaveBeenCalled(); expect(loop).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

test('a chosen project wins over the bot, and with neither nothing is captured', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const bot = vi.fn(async () => true);
  const base: Parameters<typeof useHomeEntryFlow>[0] = {
    repositories: [{ id: 'repo', name: 'Exec' }], selectedRepositoryId: 'repo', selectedBotId: 'bot-1', focusRequest: 0,
    homeAgent: { harnessId: 'codex', modelId: 'model' }, homeTerminalAgent: null,
    homeWorkMode: 'free-flow', terminalAgents: [], setHomeAgent: vi.fn(), setHomeRepositoryId: vi.fn(),
    setHomeTerminalAgent: vi.fn(), setHomeWorkMode: vi.fn(),
    onStartTerminalAgentFlow: vi.fn(), onStartLoop: vi.fn(), onStartFreeFlow: vi.fn(async () => true), onStartBotFlow: bot,
  };
  let entry!: ReturnType<typeof useHomeEntryFlow>;
  function Probe({ input }: { input: typeof base }) { entry = useHomeEntryFlow(input); return null; }
  await act(async () => root.render(<Probe input={base} />));
  try {
    expect(entry.selectedBotId).toBeNull();
    expect(entry.onCaptureBot).toBeUndefined();
    await entry.onCapture('Fix audio', 'free-flow', [], 'Fix audio');
    expect(bot).not.toHaveBeenCalled();
    await act(async () => root.render(<Probe input={{ ...base, selectedRepositoryId: null, selectedBotId: null }} />));
    expect(entry.onCapture('Nowhere', 'free-flow', [], 'Nowhere')).toBe(false);
    expect(bot).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});
