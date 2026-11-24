import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { VoiceHuddleDock, type VoiceHuddleDockProps } from '../VoiceHuddleDock.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const codex = { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' };
const choices = [{ id: 'tasks', name: 'Tasks' }, { id: 'project:vox', name: 'vox' }];
const agents = [{ id: 'codex', name: 'Codex' }, { id: 'claude_code', name: 'Claude Code' }];
const models = [
  { id: 'gpt-5', name: 'GPT-5', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
  { id: 'o3', name: 'o3' },
];

const show = async (props: Partial<VoiceHuddleDockProps> = {}): Promise<{
  mute: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  choose: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  expand: ReturnType<typeof vi.fn>;
}> => {
  const mute = vi.fn();
  const end = vi.fn();
  const choose = vi.fn();
  const stop = vi.fn();
  const expand = vi.fn();
  await act(async () => {
    root.render(
      <VoiceHuddleDock
        state="listening"
        muted={false}
        destinationLabel="vox - Codex"
        onChoose={choose}
        onMuteChange={mute}
        onEnd={end}
        {...props}
      />,
    );
  });
  return { mute, end, choose, stop, expand };
};

const button = (name: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith(name));
  if (!found) throw new Error(`no button ${name}`);
  return found;
};

test('expanded card renders status, destination, Mute/Unmute, End call, and Stop lesson', async () => {
  const stop = vi.fn();
  const { mute, end } = await show({ destinationLabel: 'vox - Codex' });
  expect(host.querySelector('[data-testid=voice-huddle-dock]')).not.toBeNull();
  expect(host.querySelector('[data-testid=voice-call-status]')).toBeNull();
  expect(host.querySelector('.pill-loader-head')).not.toBeNull();
  expect(host.querySelector('[role=status]')?.textContent).toBe('Listening');
  expect(host.querySelector('[data-testid=destination]')?.textContent).toBe('vox');

  await act(async () => { button('Mute microphone').click(); });
  expect(mute).toHaveBeenCalledWith(true);
  await act(async () => { button('End call').click(); });
  expect(end).toHaveBeenCalledTimes(1);

  await show({ lesson: { step: 1, total: 3 }, onStopLesson: stop });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Teaching 1 of 3');
  await act(async () => { button('Stop the lesson').click(); });
  expect(stop).toHaveBeenCalledTimes(1);

  const muted = await show({ muted: true, endFailed: true });
  expect(host.querySelector('[role=status]')?.textContent).toBe('End failed');
  await act(async () => { button('Unmute microphone').click(); });
  expect(muted.mute).toHaveBeenCalledWith(false);
  await act(async () => { button("Retry ending call. Couldn't end the call.").click(); });
  expect(muted.end).toHaveBeenCalledTimes(1);
});

test('expanded card renders Row 2 with rightmost agent icon and model picker when present, and omits it when absent', async () => {
  await show({ destinationLabel: 'Tasks' });
  expect(host.querySelector('[data-testid=pill-tools]')).toBeNull();
  expect(host.querySelector('[data-testid=destination]')).toBeNull();

  await show({ agent: codex, models, selectedModelId: 'gpt-5', effort: 'high' });
  const tools = host.querySelector('[data-testid=pill-tools]');
  expect(tools).not.toBeNull();
  expect(tools?.querySelector('[data-testid=agent-icons]')?.textContent).toBe('');
  expect(tools?.querySelector('[data-testid=agent-icons]')?.getAttribute('aria-label')).toBe('Agent: Codex, GPT-5');
  expect(tools?.querySelector('[data-testid=model-picker]')?.getAttribute('aria-label')).toBe(
    'Change model and effort. Now GPT-5, High effort.',
  );
  const model = tools?.querySelector('[data-testid=model-picker]');
  expect(model?.querySelector('[data-bars="2"][data-lit="2"]')).not.toBeNull();
});

test('upward popover menus open for destination, agent, and model, pick items, and close on Escape or outside click', async () => {
  const { choose } = await show({
    agent: codex,
    choices,
    selectedPlaceId: 'tasks',
    agents,
    models,
    selectedModelId: 'gpt-5',
    effort: 'low',
  });

  // Destination menu
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid=destination-picker]')?.click(); });
  expect(document.querySelector('[data-testid=voice-huddle-menu] [data-testid=destination-menu]')).not.toBeNull();
  const placeOptions = [...document.querySelectorAll<HTMLButtonElement>('[data-testid=voice-huddle-menu] [role=option]')];
  await act(async () => { placeOptions[1]?.click(); });
  expect(choose).toHaveBeenCalledWith({ kind: 'place', id: 'project:vox' });
  expect(document.querySelector('[data-testid=voice-huddle-menu]')).toBeNull();

  // Agent menu
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid=agent-picker]')?.click(); });
  expect(document.querySelector('[data-testid=voice-huddle-menu] [aria-label="Choose coding agent"]')).not.toBeNull();
  const agentOptions = [...document.querySelectorAll<HTMLButtonElement>('[data-testid=voice-huddle-menu] [role=option]')];
  agentOptions[1]?.focus();
  await act(async () => { agentOptions[1]?.click(); });
  expect(choose).toHaveBeenCalledWith({ kind: 'agent', id: 'claude_code' });
  expect(document.activeElement).toBe(host.querySelector('[data-testid=agent-picker]'));
  expect(document.querySelector('[data-testid=voice-huddle-menu]')).toBeNull();

  // Model & effort menu
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid=model-picker]')?.click(); });
  const slider = document.querySelector<HTMLElement>('[data-testid=voice-huddle-menu] [role=slider]');
  expect(slider).not.toBeNull();
  await act(async () => { slider?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(choose).toHaveBeenCalledWith({ kind: 'effort', id: 'high' });
  expect(document.querySelector('[data-testid=voice-huddle-menu]')).not.toBeNull();

  await act(async () => { document.querySelector<HTMLButtonElement>('[title="Choose model"]')?.click(); });
  const modelOptions = [...document.querySelectorAll<HTMLButtonElement>('[data-testid=voice-huddle-menu] [role=option]')];
  await act(async () => { modelOptions[1]?.click(); });
  expect(choose).toHaveBeenCalledWith({ kind: 'model', id: 'o3' });
  expect(document.querySelector('[data-testid=voice-huddle-menu]')).toBeNull();

  // Escape closes open menu
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid=destination-picker]')?.click(); });
  expect(document.querySelector('[data-testid=voice-huddle-menu]')).not.toBeNull();
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(document.querySelector('[data-testid=voice-huddle-menu]')).toBeNull();

  // Clicking outside closes open menu
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid=agent-picker]')?.click(); });
  expect(document.querySelector('[data-testid=voice-huddle-menu]')).not.toBeNull();
  await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  expect(document.querySelector('[data-testid=voice-huddle-menu]')).toBeNull();
});

test('collapsed vertical mini-totem expands the sidebar and operates Mute/Unmute, End call, and Stop lesson', async () => {
  const expand = vi.fn();
  const stop = vi.fn();
  const { mute, end } = await show({
    collapsed: true,
    onExpandSidebar: expand,
    lesson: { step: 2, total: 4 },
    onStopLesson: stop,
  });
  expect(host.querySelector('[data-testid=voice-huddle-collapsed]')).not.toBeNull();
  expect(host.querySelector('[data-testid=voice-huddle-collapsed] .pill-loader-head')).not.toBeNull();
  expect(host.querySelector('[data-testid=voice-huddle-collapsed]')?.className).toContain('gap-2');
  expect(host.querySelector('[data-testid=voice-huddle-dock]')).toBeNull();

  const expandBtn = host.querySelector<HTMLButtonElement>('[data-testid=voice-huddle-expand]');
  expect(expandBtn).not.toBeNull();
  await act(async () => { expandBtn?.click(); });
  expect(expand).toHaveBeenCalledTimes(1);

  await act(async () => { button('Stop the lesson').click(); });
  expect(stop).toHaveBeenCalledTimes(1);
  await act(async () => { button('Mute microphone').click(); });
  expect(mute).toHaveBeenCalledWith(true);
  await act(async () => { button('End call').click(); });
  expect(end).toHaveBeenCalledTimes(1);

  const muted = await show({ collapsed: true, muted: true });
  expect(host.querySelector('[data-testid=voice-huddle-expand]')).toBeNull();
  await act(async () => { button('Unmute microphone').click(); });
  expect(muted.mute).toHaveBeenCalledWith(false);
});

test.each([
  { id: 'terminal:curated:antigravity', name: 'AGY (Terminal)' },
  { id: 'pi', name: 'Pi' },
])('docked call can select its only offered agent with no current identity: $name', async (only) => {
  const { choose } = await show({ agent: null, agents: [only] });
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid=agent-picker]');
  expect(trigger).not.toBeNull();
  await act(async () => { trigger?.click(); });
  const option = document.querySelector<HTMLButtonElement>('[role=option]');
  expect(option?.textContent).toContain(only.name);
  await act(async () => { option?.click(); });
  expect(choose).toHaveBeenCalledWith({ kind: 'agent', id: only.id });
});

test('a bot can open its offered models even when the current model has no effort ladder', async () => {
  await show({ agent: codex, choices: [{id:'personal:a',name:'Research',kind:'bot'}], selectedPlaceId:'personal:a',
    models:[{id:'gpt-5',name:'GPT-5'}], selectedModelId:'gpt-5' });
  expect(host.querySelector('[data-testid=model-picker]')?.getAttribute('aria-label')).toContain('GPT-5');
  expect(host.querySelector('[data-testid=model-picker] [data-bars="3"][data-lit="0"]')).not.toBeNull();
  expect(host.querySelector('[data-testid=model-label]')).toBeNull();
});
