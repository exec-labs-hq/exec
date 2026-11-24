import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceAgentMenu } from '../../../../voice/components/VoicePickerPanels.js';
import { HarnessModelPicker } from '../HarnessModelPicker.js';
import { HarnessPickerPanel } from '../HarnessModelPickerMenus.js';

let host: HTMLDivElement; let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const chat = [{ harnessId: 'codex', displayName: 'Codex' }, { harnessId: 'pi', displayName: 'Pi' }];
const terminal = [
  { id: 'terminal:managed:codex', name: 'Codex', icon: 'terminal:managed:codex' },
  { id: 'terminal:curated:droid', name: 'Droid', icon: 'terminal:curated:droid' },
];
const names = (): string[] => [...host.querySelectorAll('[role="option"]')].map((node) => (node.textContent ?? '').replace('Selected', ''));
const mode = (label: string): HTMLButtonElement => host.querySelector(`[role="radio"][aria-label="${label}"]`)!;

async function render(props: Partial<Parameters<typeof HarnessPickerPanel>[0]> = {}): Promise<{ onTerminal: ReturnType<typeof vi.fn> }> {
  const onTerminal = vi.fn();
  await act(async () => root.render(
    <HarnessPickerPanel harnessId="codex" inventory={chat} terminalAgents={terminal}
      onHarnessChange={() => {}} onTerminalAgentChange={onTerminal} onPickerChange={() => {}} {...props} />,
  ));
  return { onTerminal };
}

test('with both kinds on offer it opens on Chat and lists only chat agents', async () => {
  await render();
  expect(mode('Chat').getAttribute('aria-checked')).toBe('true');
  expect(names()).toEqual(['Codex', 'Pi']);
});

test('switching to Terminal lists the terminal view of an agent and picking it delivers that id', async () => {
  const { onTerminal } = await render();
  await act(async () => mode('Terminal').click());
  expect(names()).toEqual(['Codex', 'Droid']);
  await act(async () => (host.querySelectorAll('[role="option"]')[0] as HTMLElement).click());
  expect(onTerminal).toHaveBeenCalledWith(terminal[0]);
});

test('a chosen terminal agent opens the panel on Terminal and is marked selected there', async () => {
  await render({ harnessId: null, selectedTerminalId: terminal[0]!.id });
  expect(mode('Terminal').getAttribute('aria-checked')).toBe('true');
  expect(host.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('Codex');
});

test('one kind alone shows no toggle and still lists its agents', async () => {
  await render({ terminalAgents: [] });
  expect(host.querySelector('[role="radiogroup"]')).toBeNull();
  expect(names()).toEqual(['Codex', 'Pi']);
  await render({ inventory: [], harnessId: null });
  expect(host.querySelector('[role="radiogroup"]')).toBeNull();
  expect(names()).toEqual(['Codex', 'Droid']);
});

test('the toggle falls away when a kind disappears mid-view, so no agent is hidden', async () => {
  await render({ harnessId: null, selectedTerminalId: terminal[0]!.id });
  await render({ terminalAgents: [], selectedTerminalId: null, harnessId: 'codex' });
  expect(names()).toEqual(['Codex', 'Pi']);
  expect(host.querySelector('[role="radiogroup"]')).toBeNull();
});

test('the mode toggle and settings button sit outside the listbox', async () => {
  await render({ onOpenAgentSettings: vi.fn() });
  const listbox = host.querySelector('[role="listbox"][aria-label="Choose coding agent"]')!;
  const settings = [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Manage agents')!;
  expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(2);
  expect(listbox.contains(mode('Chat'))).toBe(false);
  expect(listbox.contains(settings)).toBe(false);
});

test('catalog refreshes preserve browsing and a new selected identity resets it', async () => {
  await render();
  await act(async () => mode('Terminal').click());
  await render({ inventory: [...chat], terminalAgents: [terminal[1]!] });
  expect(mode('Terminal').getAttribute('aria-checked')).toBe('true');
  await render({ harnessId: 'pi' });
  expect(mode('Chat').getAttribute('aria-checked')).toBe('true');
});

test('the Voice picker tracks a selected terminal even when it is absent from available rows', async () => {
  const agents = [{ id: 'codex', name: 'Codex' }, terminal[1]!];
  await act(async () => root.render(<VoiceAgentMenu agents={agents} selectedId="codex" onChoose={vi.fn()} />));
  await act(async () => root.render(<VoiceAgentMenu agents={agents} selectedId="terminal:managed:opencode" onChoose={vi.fn()} />));
  expect(mode('Terminal').getAttribute('aria-checked')).toBe('true');
  expect(names()).toEqual(['Droid']);
  expect(host.querySelector('[role="option"][aria-selected="true"]')).toBeNull();
});

function PickerWithTrigger(): React.JSX.Element {
  const [picker, setPicker] = useState<Parameters<typeof HarnessModelPicker>[0]['picker']>('harness');
  return <HarnessModelPicker inventory={[]} harnessId={null} modelId={null} models={[]} modelsLoading={false}
    terminalAgents={terminal} onTerminalAgentChange={vi.fn()} picker={picker} onPickerChange={setPicker}
    onHarnessChange={vi.fn()} onModelChange={vi.fn()} onOpenAgentSettings={vi.fn()} />;
}

test.each(['Escape', 'selection'])('the composer restores trigger focus after %s', async (action) => {
  await act(async () => root.render(<PickerWithTrigger />));
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
  const option = host.querySelector<HTMLButtonElement>('[role="option"]')!;
  option.focus();
  await act(async () => {
    if (action === 'Escape') option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    else option.click();
  });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
});

function Controlled(): React.JSX.Element {
  const [picker, setPicker] = useState<'harness' | 'model' | null>(null);
  return (
    <HarnessModelPicker inventory={[]} harnessId={null} modelId={null} models={[]} modelsLoading={false}
      terminalAgents={terminal} terminalAgent={terminal[0]!} onTerminalAgentChange={() => {}}
      picker={picker} onPickerChange={setPicker} onHarnessChange={() => {}} onModelChange={() => {}} onOpenAgentSettings={() => {}} />
  );
}
const trigger = (): HTMLButtonElement => host.querySelector('button[aria-haspopup="listbox"]')!;

test('picking an agent with the pointer does not move focus back onto the trigger', async () => {
  await act(async () => root.render(<Controlled />));
  await act(async () => trigger().click());
  const option = host.querySelector('[role="option"]') as HTMLElement;
  await act(async () => {
    option.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    option.click();
  });
  expect(document.activeElement).not.toBe(trigger());
});

test('closing the picker with Escape returns focus to the trigger', async () => {
  await act(async () => root.render(<Controlled />));
  await act(async () => trigger().click());
  await act(async () => {
    host.querySelector('[role="option"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(document.activeElement).toBe(trigger());
});
