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
test('with an agent picker the agent mark is the button, and it is independent of the destination picker', async () => {
  const agent = { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' };
  const toggleAgent = vi.fn();
  const toggleDestination = vi.fn();
  await show({ agent, agentPicker: { open: true, onToggle: toggleAgent }, picker: { open: false, onToggle: toggleDestination } });
  const mark = host.querySelector<HTMLButtonElement>('[data-testid=agent-picker]');
  expect(mark?.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[data-testid=destination-picker]')?.getAttribute('aria-expanded')).toBe('false');
  await act(async () => { mark?.click(); });
  expect(toggleAgent).toHaveBeenCalledTimes(1);
  expect(toggleDestination).not.toHaveBeenCalled();
  expect([...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
    'Change where work goes. Now Tasks.', 'Change agent. Now Codex, GPT-5.', 'Mute microphone', 'End call',
  ]);
});

test('the model button sits beside the agent as a circular button with effort bars and no chevron, and toggles on its own', async () => {
  const agent = { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' };
  const toggleModel = vi.fn();
  const toggleAgent = vi.fn();
  await show({
    agent,
    agentPicker: { open: false, onToggle: toggleAgent },
    modelPicker: { open: true, onToggle: toggleModel, modelName: 'GPT-5', efforts: [{ id: 'low' }, { id: 'high' }], effort: 'high', effortLabel: 'High' },
  });
  const model = host.querySelector<HTMLButtonElement>('[data-testid=model-picker]');
  expect(model?.getAttribute('aria-label')).toBe('Change model and effort. Now GPT-5, High effort.');
  expect(model?.getAttribute('aria-haspopup')).toBe('dialog');
  expect(model?.getAttribute('aria-expanded')).toBe('true');
  expect(model?.className).toContain('size-8');
  expect(model?.className).toContain('rounded-pill');
  // The effort as bars inside the circular button, with no chevron.
  expect(model?.querySelector('[data-lit]')?.getAttribute('data-lit')).toBe('2');
  expect(model?.querySelector('svg')).toBeNull();
  const order = [...host.querySelectorAll('button')].map((button) => button.getAttribute('data-testid'));
  expect(order.indexOf('agent-picker')).toBeLessThan(order.indexOf('model-picker'));
  await act(async () => { model?.click(); });
  expect(toggleModel).toHaveBeenCalledTimes(1);
  expect(toggleAgent).not.toHaveBeenCalled();
});

test('without a model picker there is no model button', async () => {
  await show({});
  expect(host.querySelector('[data-testid=model-picker]')).toBeNull();
});
