/**
 * A lesson opened again from a chat's results (feature: saved lessons). The Board kept nothing once
 * another lesson started, so a lesson could not be seen again; now it is an Explanation artifact.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { parseSavedLesson, SAVED_DRAW_MS, savedLessonAt } from '../model/saved-lesson.js';
import { SavedLesson } from '../components/SavedLesson.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} });
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));

const BOARD = JSON.stringify({ schema: 1, steps: ['First idea.', 'Second idea.', 'Third idea.'].map((say, i) => ({
  id: `s${i}`, say, anchor: { type: 'board' }, ops: [{ op: 'label', at: [0.5, 0.2 + i * 0.2], text: `idea ${i + 1}` }],
})) });

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const saying = () => host.querySelector('[role=status]')?.textContent;

test('only a lesson is read as one', () => {
  expect(parseSavedLesson(BOARD)).toHaveLength(3);
  for (const text of ['', '{', '{"steps":[]}', '[1]', 'null']) expect(parseSavedLesson(text)).toBeNull();
});

test('a step is shown with the ones before it already drawn and itself drawing from now', () => {
  const view = savedLessonAt('a1', 'Ideas', parseSavedLesson(BOARD)!, 1, 5_000);
  expect(view.scenes.map((scene) => [scene.index, scene.startedAt])).toEqual([[0, 0], [1, 5_000]]);
  expect(view.scenes.every((scene) => scene.total === 3 && scene.title === 'Ideas')).toBe(true);
  const long = savedLessonAt('a1', 'Ideas', [{ ...parseSavedLesson(BOARD)![0]!, say: 'word '.repeat(80) }], 0, 0);
  expect(long.scenes[0]!.sayMs, 'read, not heard: drawn quicker than it would be said').toBe(SAVED_DRAW_MS);
});

test('the saved lesson opens on its first step and steps through, with its title and sentence', async () => {
  await act(async () => { root.render(<SavedLesson lessonId="a1" title="Ideas" load={async () => BOARD} />); });
  expect(host.querySelector('h1')?.textContent).toBe('Ideas');
  expect(saying()).toBe('First idea.');
  expect(button('Previous step').disabled).toBe(true);
  await act(async () => { button('Next step').click(); });
  expect(saying()).toBe('Second idea.');
  await act(async () => { button('Step 3').click(); });
  expect(saying()).toBe('Third idea.');
  expect(button('Next step').disabled).toBe(true);
  expect(host.textContent).toContain('idea 3');
});

test('a lesson that cannot be read says so and can be loaded again', async () => {
  const load = vi.fn().mockResolvedValueOnce('not a lesson').mockResolvedValueOnce(BOARD);
  await act(async () => { root.render(<SavedLesson lessonId="a1" title="Ideas" load={load} />); });
  expect(host.textContent).toContain('This lesson could not be shown.');
  const retry = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
  await act(async () => { retry.click(); });
  expect(saying()).toBe('First idea.');
});
