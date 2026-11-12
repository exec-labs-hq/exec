/** A lesson the chat taught opens in its results once (feature: saved lessons). */
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useKeptLesson } from '../runtime/useKeptLesson.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  take: vi.fn(),
  epoch: vi.fn(),
  subscribe: vi.fn(),
  kept: null as null | ((event: { conversationId: string }) => void),
}));
vi.mock('../../../platform/tauri/teach.js', () => ({
  teachTakeLesson: native.take,
  onLessonKept: (handler: (event: { conversationId: string }) => void) => native.subscribe(handler),
}));

vi.mock('../../../platform/tauri/auth.js', () => ({ getClerkAuthEpoch: native.epoch }));

const LESSON = { artifactId: 'a1', slug: 'loops', title: 'Loops', draft: true };
const open = vi.fn();
function Probe({ id }: { id: string }): null { useKeptLesson(id, open); return null; }
let root: ReturnType<typeof createRoot>;
const flush = async (): Promise<void> => { await act(async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); }); };
let epoch = 0;
beforeEach(() => {
  vi.clearAllMocks(); epoch += 1;
  native.epoch.mockImplementation(async () => epoch);
  native.take.mockReset().mockResolvedValue(null);
  native.subscribe.mockImplementation(async (handler: (event: { conversationId: string }) => void) => {
    native.kept = handler; return () => { if (native.kept === handler) native.kept = null; };
  });
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('a lesson kept before the chat was shown opens when it is shown, once it is on screen', async () => {
  native.take.mockResolvedValueOnce(LESSON);
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  expect(native.take).toHaveBeenCalledWith('c1');
  expect(open).toHaveBeenCalledWith(LESSON);
});

test('a lesson kept while the chat is shown opens at once; another chat\'s lesson is left for it', async () => {
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  expect(open).not.toHaveBeenCalled();
  native.take.mockResolvedValueOnce(LESSON);
  await act(async () => { native.kept?.({ conversationId: 'c2' }); });
  await flush();
  expect(native.take).toHaveBeenCalledTimes(1);
  await act(async () => { native.kept?.({ conversationId: 'c1' }); });
  await flush();
  expect(open).toHaveBeenCalledWith(LESSON);
});


test('the listener is registered before the initial take can race a saved lesson', async () => {
  let attached!: () => void;
  native.subscribe.mockImplementationOnce((handler: (event: { conversationId: string }) => void) => new Promise((resolve) => {
    attached = () => { native.kept = handler; resolve(() => { native.kept = null; }); };
  }));
  await act(async () => { root.render(<Probe id="c1" />); });
  expect(native.take).not.toHaveBeenCalled();
  native.take.mockResolvedValueOnce(LESSON);
  await act(async () => { attached(); });
  await flush();
  expect(open).toHaveBeenCalledWith(LESSON);
});

test('StrictMode takes and delivers a kept lesson exactly once', async () => {
  native.take.mockResolvedValueOnce(LESSON);
  await act(async () => { root.render(<StrictMode><Probe id="c1" /></StrictMode>); });
  await flush();
  expect(open).toHaveBeenCalledExactlyOnceWith(LESSON);
  expect(native.take).toHaveBeenCalledTimes(1);
});

test('a take that finishes after unmount is delivered when that chat is next mounted', async () => {
  let resolveTake!: (lesson: typeof LESSON) => void;
  native.take.mockImplementationOnce(() => new Promise((resolve) => { resolveTake = resolve; }));
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  await act(async () => { root.render(null); });
  await act(async () => { resolveTake(LESSON); });
  expect(open).not.toHaveBeenCalled();
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  expect(open).toHaveBeenCalledExactlyOnceWith(LESSON);
  expect(native.take).toHaveBeenCalledTimes(1);
});

test('a remounted chat shares a native take still in flight', async () => {
  let resolveTake!: (lesson: typeof LESSON) => void;
  native.take.mockImplementationOnce(() => new Promise((resolve) => { resolveTake = resolve; }));
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  await act(async () => { root.render(null); });
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  await act(async () => { resolveTake(LESSON); });
  await flush();
  expect(open).toHaveBeenCalledExactlyOnceWith(LESSON);
  expect(native.take).toHaveBeenCalledTimes(1);
});

test('sign-out during a take cannot cache or show an old account lesson after returning', async () => {
  let resolveTake!: (lesson: typeof LESSON) => void;
  native.take.mockImplementationOnce(() => new Promise((resolve) => { resolveTake = resolve; }));
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  await act(async () => { root.render(null); });
  epoch += 1;
  await act(async () => { resolveTake(LESSON); });
  epoch += 1;
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  expect(open).not.toHaveBeenCalled();
});

test('a save event overtaking a nonempty take opens both consumed lessons', async () => {
  let resolveTake!: (lesson: typeof LESSON) => void;
  const next = { ...LESSON, artifactId: 'a2' };
  native.take.mockImplementationOnce(() => new Promise((resolve) => { resolveTake = resolve; })).mockResolvedValueOnce(next);
  await act(async () => { root.render(<Probe id="c1" />); });
  await flush();
  await act(async () => { native.kept?.({ conversationId: 'c1' }); resolveTake(LESSON); });
  await flush();
  expect(open.mock.calls.map(([lesson]) => lesson.artifactId)).toEqual(['a1', 'a2']);
  expect(native.take).toHaveBeenCalledTimes(2);
});

test('the bounded cache keeps its consumed lessons and leaves excess takes with native', async () => {
  let resolveTake!: (lesson: typeof LESSON) => void;
  native.take.mockImplementation(() => new Promise((resolve) => { resolveTake = resolve; }));
  for (let index = 0; index < 8; index += 1) {
    await act(async () => { root.render(<Probe id={`c${index}`} />); });
    await flush();
    await act(async () => { root.render(null); });
    await act(async () => { resolveTake({ ...LESSON, artifactId: `a${index}` }); });
  }
  await act(async () => { root.render(<Probe id="overflow" />); });
  await flush();
  expect(native.take).toHaveBeenCalledTimes(8);
  await act(async () => { root.render(<Probe id="c0" />); });
  await flush();
  expect(open).toHaveBeenCalledExactlyOnceWith({ ...LESSON, artifactId: 'a0' });
  expect(native.take).toHaveBeenCalledTimes(8);
});
