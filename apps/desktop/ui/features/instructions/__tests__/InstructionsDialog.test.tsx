import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { InstructionsDialog } from '../components/InstructionsDialog.js';
import * as api from '../api/agent-instructions.js';
import { instructionsErrorCopy } from '../model/instructions-copy.js';

vi.mock('../api/agent-instructions.js', () => ({ readAgentInstructions: vi.fn(), saveAgentInstructions: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const read = vi.mocked(api.readAgentInstructions);
const save = vi.mocked(api.saveAgentInstructions);
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); read.mockReset(); save.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const loaded = (content: string, exists: boolean, sha256 = 'sha-0'): api.AgentInstructions =>
  ({ content, exists, sha256 }) as api.AgentInstructions;
const box = (): HTMLTextAreaElement => document.querySelector('textarea')!;
const button = (label: string, scope: ParentNode = document): HTMLButtonElement =>
  [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), value);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function open(onClose = vi.fn()): Promise<typeof onClose> {
  await act(async () => root.render(<InstructionsDialog threadId="t1" subject="Exec" onClose={onClose} />));
  return onClose;
}

test('shows the saved instructions, and Save stays off until the text changes', async () => {
  read.mockResolvedValue({ content: 'Be brief.', exists: true, sha256: 'sha-0' });
  await open();
  expect(box().value).toBe('Be brief.');
  expect(read).toHaveBeenCalledWith('t1', undefined);
  expect(button('Save').disabled).toBe(true);
  await type('Be brief. Test first.');
  expect(button('Save').disabled).toBe(false);
});

test('saving writes the text for that thread and closes', async () => {
  read.mockResolvedValue(loaded('', false, 'sha-0'));
  save.mockResolvedValue(loaded('Test first.', true, 'sha-1'));
  const onClose = await open();
  await type('Test first.');
  await act(async () => button('Save').click());
  expect(save).toHaveBeenCalledWith('t1', 'Test first.', 'sha-0', undefined);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('a failed save stays open, keeps the text and explains in plain words', async () => {
  read.mockResolvedValue({ content: '', exists: false, sha256: null });
  save.mockRejectedValue(Object.assign(new Error('/private/path'), { code: 'exec_scaffold_conflict' }));
  const onClose = await open();
  await type('x');
  await act(async () => button('Save').click());
  expect(onClose).not.toHaveBeenCalled();
  expect(box().value).toBe('x');
  expect(document.body.textContent).toContain('broken Exec marker');
  expect(document.body.textContent).not.toContain('/private/path');
});

test('text over the limit cannot be saved', async () => {
  read.mockResolvedValue({ content: '', exists: false, sha256: null });
  await open();
  await type('a'.repeat(64_001));
  expect(button('Save').disabled).toBe(true);
  expect(document.body.textContent).toContain('too long');
  expect(save).not.toHaveBeenCalled();
});

test('a box that failed to load cannot be saved over the real file', async () => {
  read.mockRejectedValue(Object.assign(new Error('x'), { code: 'instructions_not_editable' }));
  await open();
  expect(box().disabled).toBe(true);
  expect(button('Save').disabled).toBe(true);
  expect(document.body.textContent).toContain('link');
});

test('a canvas style loads and saves for its own folder, with the style words and limit', async () => {
  read.mockResolvedValue(loaded('Calm.', true, 'sha-calm'));
  save.mockResolvedValue(loaded('Calm. Warm.', true, 'sha-warm'));
  const scope = { surface: 'canvas', slug: 'landing' } as const;
  await act(async () => root.render(<InstructionsDialog threadId="t1" subject="Landing" scope={scope} onClose={vi.fn()} />));
  expect(read).toHaveBeenCalledWith('t1', scope);
  expect(document.body.textContent).toContain('Style');
  expect(document.body.textContent).toContain('/ 8.0 KB');
  await type('Calm. Warm.');
  await act(async () => button('Save').click());
  expect(save).toHaveBeenCalledWith('t1', 'Calm. Warm.', 'sha-calm', scope);
  await type('a'.repeat(8_001));
  expect(button('Save').disabled).toBe(true);
});

test('the save shortcut does nothing while the text is unchanged', async () => {
  read.mockResolvedValue({ content: 'Be brief.', exists: true, sha256: 'sha-0' });
  const onClose = await open();
  await act(async () => { box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })); });
  expect(save).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test('project scope shows AGENTS.md and CLAUDE.md badges and help copy, while canvas scope omits CLAUDE.md', async () => {
  read.mockResolvedValue(loaded('Be brief.', true, 'sha-1'));
  await open();
  const dialog = document.querySelector('dialog')!;
  const badges = [...dialog.querySelectorAll('span, code')].map((el) => el.textContent?.trim());
  expect(badges).toContain('AGENTS.md');
  expect(badges).toContain('CLAUDE.md');
  const helpText = (box().getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
  expect(helpText).toContain('CLAUDE.md');

  const scope = { surface: 'canvas', slug: 'landing' } as const;
  await act(async () => root.render(<InstructionsDialog threadId="t1" subject="Landing" scope={scope} onClose={vi.fn()} />));
  expect(document.querySelector('dialog')?.textContent).not.toContain('CLAUDE.md');
});

test('passes expected_sha256 on save and lets conflict refresh sha256 without losing the draft', async () => {
  read.mockResolvedValueOnce(loaded('Old', true, 'sha-1'));
  save.mockRejectedValueOnce(Object.assign(new Error('stale'), { code: 'conflict' }));
  const onClose = vi.fn();
  await act(async () => root.render(<InstructionsDialog threadId="thread-1" subject="Exec" onClose={onClose} />));
  await type('My draft');
  await act(async () => button('Save').click());
  expect(save).toHaveBeenNthCalledWith(1, 'thread-1', 'My draft', 'sha-1', undefined);
  expect(onClose).not.toHaveBeenCalled();
  expect(box().value).toBe('My draft');
  const conflictCopy = instructionsErrorCopy({ code: 'conflict' }, 'save');
  expect(conflictCopy).not.toBe('The instructions could not be saved. Try again.');
  expect(document.body.textContent).toContain(conflictCopy);

  read.mockResolvedValueOnce(loaded('Newer disk text', true, 'sha-2'));
  save.mockResolvedValueOnce(loaded('My draft', true, 'sha-3'));
  const retry = button('Try again');
  expect(retry).toBeDefined();
  await act(async () => retry.click());
  expect(read).toHaveBeenLastCalledWith('thread-1', undefined);
  expect(box().value).toBe('My draft');

  await act(async () => button('Save').click());
  expect(save).toHaveBeenNthCalledWith(2, 'thread-1', 'My draft', 'sha-2', undefined);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('retargeting to a thread whose load fails clears the old draft and offers inline retry', async () => {
  read.mockResolvedValueOnce(loaded('Alpha', true, 'sha-a'));
  const onClose = vi.fn();
  await act(async () => root.render(<InstructionsDialog threadId="t1" subject="One" onClose={onClose} />));
  expect(box().value).toBe('Alpha');

  read.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'workspace_unavailable' }));
  await act(async () => root.render(<InstructionsDialog threadId="t2" subject="Two" onClose={onClose} />));
  const dialog = document.querySelector('dialog')!;
  expect(box().value).toBe('');
  expect(dialog.textContent).not.toContain('Alpha');
  expect(dialog.textContent).toContain(instructionsErrorCopy({ code: 'workspace_unavailable' }, 'load'));
  const retry = button('Try again', dialog);
  expect(retry).toBeDefined();

  read.mockResolvedValueOnce(loaded('Beta', true, 'sha-b'));
  await act(async () => retry.click());
  expect(read).toHaveBeenLastCalledWith('t2', undefined);
  expect(box().value).toBe('Beta');
});

test('exceeding the style byte limit shows inline help without dispatching an error toast', async () => {
  read.mockResolvedValue(loaded('Calm.', true, 'sha-1'));
  const scope = { surface: 'canvas', slug: 'landing' } as const;
  await act(async () => root.render(<InstructionsDialog threadId="t1" subject="Landing" scope={scope} onClose={vi.fn()} />));
  await type('a'.repeat(8_001));
  const dialog = document.querySelector('dialog')!;
  expect(button('Save').disabled).toBe(true);
  expect(dialog.textContent).toMatch(/too long|limit|under 8\.0 KB/i);
  expect(document.body.querySelector('[data-exec-toast]')).toBeNull();
});
