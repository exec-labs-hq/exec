import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceAgentIcons } from '../VoiceAgentIcons.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const codex = { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' };
const show = async (props: Parameters<typeof VoiceAgentIcons>[0]): Promise<void> => { await act(async () => { root.render(<VoiceAgentIcons {...props} />); }); };

test('without a picker the mark is a plain image that names the agent and model, and nothing when none is known', async () => {
  await show({ agent: codex });
  expect(host.querySelector('[data-testid=agent-icons]')?.getAttribute('aria-label')).toBe('Agent: Codex, GPT-5');
  expect(host.querySelector('button')).toBeNull();
  await show({ agent: null });
  expect(host.innerHTML).toBe('');
});

test('without a picker, the floating window drags from the mark', async () => {
  await show({ agent: codex, movesWindow: true });
  expect(host.querySelector('[data-testid=agent-icons]')?.hasAttribute('data-tauri-drag-region')).toBe(true);
});

test('with a picker the mark is one circular button with no chevron that says what it changes and what is chosen now', async () => {
  const toggle = vi.fn();
  await show({ agent: codex, movesWindow: true, picker: { open: false, onToggle: toggle } });
  const button = host.querySelector<HTMLButtonElement>('[data-testid=agent-picker]');
  expect(button?.getAttribute('aria-label')).toBe('Change agent. Now Codex, GPT-5.');
  expect(button?.getAttribute('aria-haspopup')).toBe('listbox');
  expect(button?.getAttribute('aria-expanded')).toBe('false');
  expect(button?.hasAttribute('data-tauri-drag-region')).toBe(false);
  expect(button?.className).toContain('size-8');
  expect(button?.className).toContain('rounded-pill');
  expect(button?.querySelector('svg')).toBeNull();
  await act(async () => { button?.click(); });
  expect(toggle).toHaveBeenCalledTimes(1);
});

test('the picker is a circular muted button at rest and stronger when open, matching Mute and End', async () => {
  await show({ agent: codex, picker: { open: true, onToggle: vi.fn() } });
  const button = host.querySelector('[data-testid=agent-picker]');
  expect(button?.getAttribute('aria-expanded')).toBe('true');
  expect(button?.className).toMatch(/(^| )bg-border-strong/);
  await show({ agent: codex, picker: { open: false, onToggle: vi.fn() } });
  expect(host.querySelector('[data-testid=agent-picker]')?.className).toMatch(/(^| )bg-muted/);
  expect(host.querySelector('[data-testid=agent-picker]')?.className).toContain('hover:bg-border-strong');
});

test('when no agent is known the picker still has a mark, so a missing or unready agent can be replaced', async () => {
  await show({ agent: null, picker: { open: false, onToggle: vi.fn() } });
  expect(host.querySelector('[data-testid=agent-picker]')?.getAttribute('aria-label')).toBe('Change agent. Now No agent selected.');
});

test('when showName is true the agent name is drawn visibly inside the static badge and the picker button', async () => {
  await show({ agent: codex });
  expect(host.querySelector('[data-testid=agent-icons]')?.textContent).toBe('');
  await show({ agent: codex, showName: true });
  expect(host.querySelector('[data-testid=agent-icons]')?.textContent).toBe('Codex');
  await show({ agent: codex, showName: true, picker: { open: false, onToggle: vi.fn() } });
  expect(host.querySelector('[data-testid=agent-picker]')?.textContent).toBe('Codex');
});
