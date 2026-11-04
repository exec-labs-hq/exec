import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PersonalWork, PersonalWorkRow } from '../../model/personal-types.js';
import { PersonalWorkGroup } from '../PersonalWorkGroup.js';

vi.mock('../../../orchestration/public.js', () => ({ AgentQuestions: () => null }));
let root: Root; let host: HTMLDivElement;
beforeEach(() => { Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const row = (workerId: string, tone = 'neutral'): PersonalWorkRow => ({ workerId, presentationId: workerId, depth: 0, title: workerId,
  label: 'Working', tone, cause: null, canStop: false, canRetry: false, canSteer: false, needsAnswer: false, generation: 1,
  questions: [], results: [], missing: [] }) as PersonalWorkRow;
const group = (ids: string[]): PersonalWork => ({ kind: 'work', id: 'g', pending: false, rows: ids.map((id) => row(id)) });
const actions = (extra: object) => ({ conversationId: 'chat', stopCheckingId: null, questions: null, onStop: vi.fn(), ...extra });

test('the requested row takes focus once, then the request is released', async () => {
  const onFocused = vi.fn();
  await act(async () => root.render(<PersonalWorkGroup group={group(['a', 'b'])} actions={actions({ focusWorkerId: 'b', onFocused })} />));
  expect(document.activeElement).toBe(host.querySelector('[data-worker-id="b"]'));
  expect(onFocused).toHaveBeenCalledTimes(1);
});

test('a row folded behind the summary is revealed when it is the focus', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  await act(async () => root.render(<PersonalWorkGroup group={group(ids)} actions={actions({})} />));
  expect(host.querySelector('[data-worker-id="f"]')).toBeNull();
  await act(async () => root.render(<PersonalWorkGroup group={group(ids)} actions={actions({ focusWorkerId: 'f' })} />));
  expect(document.activeElement).toBe(host.querySelector('[data-worker-id="f"]'));
});

test('a revealed row stays expanded and focused after the request is consumed and cleared', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const view = (focusWorkerId?: string) => <PersonalWorkGroup group={group(ids)} actions={actions({ focusWorkerId, onFocused: vi.fn() })} />;
  await act(async () => root.render(view('f')));
  await act(async () => root.render(view(undefined)));
  const target = host.querySelector('[data-worker-id="f"]');
  expect(target).not.toBeNull();
  expect(document.activeElement).toBe(target);
  expect(host.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true');
});
