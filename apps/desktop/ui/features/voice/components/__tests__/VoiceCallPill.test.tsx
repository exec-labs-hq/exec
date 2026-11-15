import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const show = async (props: Partial<Parameters<typeof VoiceCallPill>[0]> = {}): Promise<{ mute: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }> => {
  const mute = vi.fn();
  const end = vi.fn();
  await act(async () => {
    root.render(<VoiceCallPill state="listening" muted={false} destinationLabel="Tasks" onMuteChange={mute} onEnd={end} {...props} />);
  });
  return { mute, end };
};
const button = (name: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith(name));
  if (!found) throw new Error(`no button ${name}`);
  return found;
};

test('it names where work goes and says what the call is doing to a screen reader', async () => {
  await show();
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toBe('Baymax. Voice call. Work goes to Tasks.');
  expect(host.querySelector('[role=status]')?.textContent).toBe('Listening');
  const mark = host.querySelector('.pill-loader-head')?.closest('span.rounded-pill');
  expect(mark?.className).toContain('size-10');
});

test('mute flips the current state and end ends the call', async () => {
  const { mute, end } = await show();
  await act(async () => { button('Mute microphone').click(); });
  await act(async () => { button('End call').click(); });
  expect(mute).toHaveBeenCalledWith(true);
  expect(end).toHaveBeenCalledTimes(1);
});

test('the floating pill opens Exec without ending the call or changing the microphone', async () => {
  const open = vi.fn();
  const { mute, end } = await show({ onOpenConsole: open, movesWindow: true });
  await act(async () => { button('Open Exec').click(); });
  expect(open).toHaveBeenCalledTimes(1);
  expect(mute).not.toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();
});

test('when muted the control offers to unmute and the state says Muted', async () => {
  const { mute } = await show({ muted: true });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Muted');
  expect(button('Unmute microphone').getAttribute('aria-pressed')).toBe('true');
  await act(async () => { button('Unmute microphone').click(); });
  expect(mute).toHaveBeenCalledWith(false);
});

test('the default destination is not shown, and nothing about it is clickable', async () => {
  await show();
  expect(host.querySelector('[data-testid=destination]')).toBeNull();
  expect([...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Mute microphone', 'End call']);
});

test('only a pill in its own window can be dragged', async () => {
  await show();
  expect(host.querySelector('[data-tauri-drag-region]')).toBeNull();
  await show({ movesWindow: true });
  expect(host.querySelector('[role=group]')?.hasAttribute('data-tauri-drag-region')).toBe(true);
});

test('in the floating window the explanatory text is hoverable and still drags the window', async () => {
  await show({ movesWindow: true, destinationLabel: 'vox - Codex' });
  const target = host.querySelector('[data-testid=destination]');
  expect(target?.getAttribute('title')).toBeTruthy();
  expect(target?.hasAttribute('data-tauri-drag-region')).toBe(true);
  expect(target?.className).toContain('pointer-events-auto');
  expect(target?.className).toContain('[&_*]:pointer-events-none');
  await show({ destinationLabel: 'vox - Codex' });
  expect(host.querySelector('[data-testid=destination]')?.hasAttribute('data-tauri-drag-region')).toBe(false);
});

test('a project is named quietly, and a long name is the part that gives way, never the agent', async () => {
  await show({ destinationLabel: 'a-very-long-project-name-20261024 - Codex' });
  const parts = [...(host.querySelector('[data-testid=destination]')?.querySelectorAll('span') ?? [])];
  expect(parts[0]?.className).toContain('truncate');
  expect(parts[0]?.textContent).toBe('a-very-long-project-name-20261024');
  expect(parts[1]?.className).toContain('shrink-0');
  expect(parts[1]?.textContent).toBe('Codex');
});

test('a lesson shows its step and offers to stop it, and stays stoppable while the mic is muted', async () => {
  const stop = vi.fn();
  await show({ lesson: { step: 2, total: 5 }, onStopLesson: stop });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Teaching 2 of 5');
  await act(async () => { button('Stop the lesson').click(); });
  expect(stop).toHaveBeenCalledTimes(1);
  await show({ lesson: { step: 2, total: 5 }, onStopLesson: stop, muted: true });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Muted');
  expect(button('Stop the lesson')).toBeTruthy();
  await act(async () => { button('Stop the lesson').click(); });
  expect(stop).toHaveBeenCalledTimes(2);
  await show({ muted: true });
  expect([...host.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'Stop the lesson')).toBe(false);
});

test('thinking says Working, and the three-minute listening limit is never drawn', async () => {
  await show({ state: 'thinking' });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Working');
  for (const state of ['listening', 'ptt_capture', 'handsfree_locked'] as const) {
    await show({ state });
    expect(host.textContent, state).not.toMatch(/3m|three minutes/i);
    expect(host.querySelector('[role=group]')?.getAttribute('aria-label'), state).toBe('Baymax. Voice call. Work goes to Tasks.');
  }
});

test('the resolved agent shows one compact agent mark with model details only in its name', async () => {
  await show({ agent: { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' } });
  const icons = host.querySelector('[data-testid=agent-icons]');
  expect(icons?.getAttribute('aria-label')).toBe('Agent: Codex, GPT-5');
  expect(host.querySelector('[data-testid=model-mark]')).toBeNull();
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).not.toContain('Codex');
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain('Work goes to Tasks.');
  expect(host.querySelector('[role=status]')?.textContent).toBe('Listening');
});

test('Pi with a Claude model shows only the Pi icon', async () => {
  await show({ agent: { harnessId: 'pi', harnessName: 'Pi', modelId: 'claude-sonnet-4', modelName: 'Claude Sonnet 4' } });
  expect(host.querySelector('[data-testid=agent-icons]')?.getAttribute('aria-label')).toBe('Agent: Pi, Claude Sonnet 4');
  const images = [...host.querySelectorAll<HTMLImageElement>('[data-testid=agent-icons] img')];
  expect(images).toHaveLength(1);
  expect(images[0]?.getAttribute('src')).toContain('/pi.svg');
  expect(host.querySelector('[data-testid=model-mark]')).toBeNull();
});

test('changing model providers or using the default never adds another icon', async () => {
  for (const id of ['kimi-k2', 'gpt-5', 'claude-sonnet-4', 'acme-7b', undefined]) {
    await show({ agent: { harnessId: 'pi', harnessName: 'Pi', ...(id ? { modelId: id, modelName: id } : {}) } });
    expect(host.querySelectorAll('[data-testid=agent-icons] img')).toHaveLength(1);
    expect(host.querySelector('[data-testid=model-mark]')).toBeNull();
  }
});

test('Claude Code using Claude does not duplicate the Claude logo', async () => {
  await show({ agent: { harnessId: 'claude_code', harnessName: 'Claude Code', modelId: 'claude-sonnet-4', modelName: 'Claude Sonnet 4' } });
  expect(host.querySelectorAll('[data-testid=agent-icons] img')).toHaveLength(1);
});

test('no agent means no icons, a model without a logo still names itself, and long names stay one line', async () => {
  await show();
  expect(host.querySelector('[data-testid=agent-icons]')).toBeNull();
  const long = 'm'.repeat(80);
  await show({ agent: { harnessId: 'claude_code', harnessName: 'Claude Code', modelId: long, modelName: long } });
  const icons = host.querySelector('[data-testid=agent-icons]');
  expect(icons?.getAttribute('aria-label')).toBe(`Agent: Claude Code, ${long}`);
  expect(icons?.className).toContain('shrink-0');
  expect(host.querySelector('[data-testid=model-mark]')).toBeNull();
  expect(icons?.textContent).toBe('');
});

test('when the pill moves the window the icons are the drag target and hide their children from the pointer', async () => {
  await show({ movesWindow: true, agent: { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' } });
  const icons = host.querySelector('[data-testid=agent-icons]');
  expect(icons?.hasAttribute('data-tauri-drag-region')).toBe(true);
  expect(icons?.className).toContain('[&_*]:pointer-events-none');
});

test('with a picker the destination is always shown, as the one button that opens the list', async () => {
  const toggle = vi.fn();
  await show({ picker: { open: false, onToggle: toggle } });
  const picker = host.querySelector<HTMLButtonElement>('[data-testid=destination-picker]');
  expect(picker?.textContent).toBe('Tasks');
  expect(picker?.getAttribute('aria-haspopup')).toBe('listbox');
  expect(picker?.getAttribute('aria-expanded')).toBe('false');
  expect(picker?.getAttribute('aria-label')).toBe('Change where work goes. Now Tasks.');
  expect(host.textContent).not.toContain('Baymax');
  await act(async () => { picker?.click(); });
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[data-testid=destination]')).toBeNull();
});

test('an open list is announced, the chip names the place only, and the full destination stays in its name and tooltip', async () => {
  await show({ destinationLabel: 'vox - Codex', picker: { open: true, onToggle: vi.fn() } });
  const picker = host.querySelector('[data-testid=destination-picker]');
  expect(picker?.getAttribute('aria-expanded')).toBe('true');
  expect(picker?.textContent).toBe('vox');
  expect(picker?.getAttribute('aria-label')).toBe('Change where work goes. Now vox - Codex.');
  expect(picker?.getAttribute('title')).toBe('vox - Codex. Change where work goes.');
});

test('in the floating window the picker is clickable and is not a drag handle, while the rest of the pill still drags', async () => {
  await show({ movesWindow: true, picker: { open: false, onToggle: vi.fn() } });
  const picker = host.querySelector('[data-testid=destination-picker]');
  expect(picker?.className).toContain('pointer-events-auto');
  expect(picker?.hasAttribute('data-tauri-drag-region')).toBe(false);
  expect(host.querySelector('[role=group]')?.hasAttribute('data-tauri-drag-region')).toBe(true);
});

test('the picker does not appear without one, and it adds no control but the destination itself', async () => {
  await show({ destinationLabel: 'vox - Codex' });
  expect(host.querySelector('[data-testid=destination-picker]')).toBeNull();
  await show({ picker: { open: false, onToggle: vi.fn() } });
  expect([...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
    'Change where work goes. Now Tasks.', 'Mute microphone', 'End call',
  ]);
});

test('the assistant name is never drawn on the pill, only said to a screen reader', async () => {
  await show({ destinationLabel: 'vox - Codex', picker: { open: false, onToggle: vi.fn() } });
  expect(host.textContent).not.toContain('Baymax');
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain('Baymax');
  await show();
  expect(host.textContent).not.toContain('Baymax');
});

test('the picker reads as plain text until it is hovered or open, and then as a quiet chip', async () => {
  await show({ picker: { open: false, onToggle: vi.fn() } });
  const chip = (): string => host.querySelector('[data-testid=destination-picker]')?.className ?? '';
  expect(chip()).toContain('hover:bg-muted');
  expect(chip()).not.toMatch(/(^| )bg-muted/);
  await show({ picker: { open: true, onToggle: vi.fn() } });
  expect(chip()).toMatch(/(^| )bg-muted/);
});

test('the picker\'s highlight is not clipped: its column reaches left by the same amount the chip does, and only with a picker', async () => {
  // The chip hangs 6 points left of the text so its text lines up with the state word. The column around it
  // clips its children, so it must open up by the same amount and pad the text back, or the chip's left edge is cut flat.
  await show({ picker: { open: false, onToggle: vi.fn() } });
  const chip = host.querySelector('[data-testid=destination-picker]');
  const column = chip?.parentElement?.parentElement;
  expect(chip?.className).toContain('-ml-1.5');
  expect(column?.className).toContain('overflow-hidden');
  expect(column?.className).toContain('-ml-1.5');
  expect(column?.className).toContain('pl-1.5');
  await show({ destinationLabel: 'vox - Codex' });
  const plain = host.querySelector('[data-testid=destination]')?.parentElement?.parentElement;
  expect(plain?.className).not.toContain('-ml-1.5');
});

test('in the floating window, teaching hides agent/model config so the scene counter fits without clipping', async () => {
  const modelPicker = { open: false, onToggle: vi.fn(), modelName: 'Sonnet', efforts: [], effort: null, effortLabel: null };
  await show({
    movesWindow: true,
    lesson: { step: 2, total: 4 },
    agent: { harnessId: 'pi', harnessName: 'Pi' },
    modelPicker,
    onStopLesson: vi.fn(),
  });
  expect(host.textContent).toContain('Teaching 2 of 4');
  expect(host.querySelector('[data-testid="pill-config"]')).toBeNull();

  await show({
    movesWindow: false,
    lesson: { step: 2, total: 4 },
    agent: { harnessId: 'pi', harnessName: 'Pi' },
    modelPicker,
  });
  expect(host.querySelector('[data-testid="pill-config"]')).not.toBeNull();
});
