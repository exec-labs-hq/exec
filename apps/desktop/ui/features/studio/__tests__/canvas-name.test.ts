import { expect, test, vi } from 'vitest';
import { canvasNameIssue } from '../runtime/canvas-name.js';
import { createNameRequests } from '../runtime/name-requests.js';
import { createNamedSave } from '../runtime/workspace-naming.js';

test.each(['', '  ', 'Untitled canvas', 'untitled canvas 3', 'Untitled sketch', 'untitled sketch 2'])('"%s" is not a real name', (title) => {
  expect(canvasNameIssue(title, [])).toEqual({ kind: 'untitled' });
});

test('a taken name is matched without case or edge spaces and offers the next free one', () => {
  expect(canvasNameIssue(' landing HERO ', ['Landing hero'])).toEqual({ kind: 'taken', suggestion: 'landing HERO 2' });
  expect(canvasNameIssue('Hero', ['hero', 'Hero 2'])).toEqual({ kind: 'taken', suggestion: 'Hero 3' });
  expect(canvasNameIssue('Hero', ['Other'])).toBeNull();
});

const tab = (title: string) => ({ id: 't', kind: 'canvas' as const, projectId: 'p', slug: 's', threadId: 'th', title, pageId: null, draft: true as const });

test('a save with a bad name publishes nothing and raises a request; a good name publishes', async () => {
  const requests = createNameRequests();
  const publish = vi.fn(async () => true);
  let title = 'Untitled canvas';
  const save = createNamedSave({ getTab: () => tab(title), savedTitles: async () => ['Taken'], publish, requests });
  expect(await save('t')).toBe('needs-name');
  expect(publish).not.toHaveBeenCalled();
  expect(requests.get('t')?.issue).toEqual({ kind: 'untitled' });
  title = 'Taken';
  expect(await save('t')).toBe('needs-name');
  expect(requests.get('t')?.issue).toEqual({ kind: 'taken', suggestion: 'Taken 2' });
  title = 'Fresh';
  expect(await save('t', { reopen: false })).toBe('saved');
  expect(publish).toHaveBeenCalledExactlyOnceWith('t', { reopen: false });
  expect(requests.get('t')).toBeNull();
});

test('an unreadable saved list is a failure, not permission to save', async () => {
  const publish = vi.fn(async () => true);
  const save = createNamedSave({ getTab: () => tab('Fresh'), savedTitles: async () => { throw new Error('x'); }, publish, requests: createNameRequests() });
  expect(await save('t')).toBe('failed');
  expect(publish).not.toHaveBeenCalled();
});

test('Save refuses a failed rename even when the previous title was valid', async () => {
  let finish!: (accepted: boolean) => void;
  const pending = new Promise<boolean>((resolve) => { finish = resolve; });
  let releaseList!: (titles: string[]) => void;
  const titles = new Promise<string[]>((resolve) => { releaseList = resolve; });
  const publish = vi.fn(async () => true);
  const settleTitle = vi.fn(() => pending);
  const save = createNamedSave({ getTab: () => tab('Previous title'), settleTitle, savedTitles: () => titles, publish, requests: createNameRequests() });
  const saving = save('t');
  finish(false);
  settleTitle.mockResolvedValue(true);
  releaseList([]);
  expect(await saving).toBe('failed');
  expect(publish).not.toHaveBeenCalled();
});
