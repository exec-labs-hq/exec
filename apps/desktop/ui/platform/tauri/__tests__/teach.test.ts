import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn(), listen: vi.fn() }));
vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ label: 'teach-overlay-7' }) }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('each lesson command uses its exact wire name and snake_case arguments', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(true);
  const teach = await import('../teach.js');
  await teach.teachBegin('c1');
  await teach.teachStop('c1');
  await teach.teachEnd('c1');
  await teach.teachFade();
  const shown = await teach.teachPresent({
    conversationId: 'c1', lessonId: 'L1', index: 2, total: 5, title: null, startedAt: 99, sayMs: 1500,
  });
  expect(shown).toBe(true);
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['teach_begin', { conversation_id: 'c1' }],
    ['teach_stop', { conversation_id: 'c1' }],
    ['teach_end', { conversation_id: 'c1' }],
    ['teach_fade'],
    ['teach_present', {
      present: { conversation_id: 'c1', lesson_id: 'L1', index: 2, total: 5, title: null, started_at: 99, say_ms: 1500 },
    }],
  ]);
});

test('listeners are scoped to their own window so one display never draws what another was sent', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.listen.mockImplementation(async () => () => undefined);
  const teach = await import('../teach.js');
  const seen = vi.fn();
  await teach.onScene(seen);
  await teach.onFade(vi.fn());
  await teach.onLessonStep(vi.fn());
  await teach.onLessonEnd(vi.fn());
  const calls = mocks.listen.mock.calls as Array<[string, (event: { payload: unknown }) => void, { target: string }]>;
  expect(calls.map(([name]) => name)).toEqual(['teach://scene', 'teach://fade', 'teach://step', 'teach://end']);
  for (const [, , options] of calls) expect(options).toEqual({ target: 'teach-overlay-7' });
  calls[0]?.[1]({ payload: { index: 3 } });
  expect(seen).toHaveBeenCalledWith({ index: 3 });
});

test('in a browser preview nothing is sent and nothing is listened to', async () => {
  const teach = await import('../teach.js');
  await expect(teach.teachBegin('c1')).resolves.toBeUndefined();
  await expect(teach.teachPresent({
    conversationId: 'c', lessonId: 'l', index: 0, total: 1, title: null, startedAt: 0, sayMs: 0,
  })).resolves.toBe(true);
  await teach.onScene(vi.fn());
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
  expect(mocks.listen).not.toHaveBeenCalled();
});

test('synthetic lesson grant keys retain exact chat ownership and correlate successful handoff', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const teach = await import('../teach.js');
  await teach.teachBegin('voice-lesson:call-1', 'owned-chat');
  await teach.teachSetFollowUps(['Why?'], 'voice-lesson:call-1');
  await teach.teachOpenConsole();
  await teach.teachCompleteHandoff(19);
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['teach_begin', { conversation_id: 'voice-lesson:call-1', owner_conversation_id: 'owned-chat' }],
    ['teach_set_follow_ups', { follow_ups: ['Why?'], conversation_id: 'voice-lesson:call-1' }],
    ['teach_open_console'],
    ['teach_open_console', { completed_handoff: 19 }],
  ]);
});
