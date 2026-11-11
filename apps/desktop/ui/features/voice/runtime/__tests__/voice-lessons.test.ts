import { expect, test, vi } from 'vitest';

import { lessonKey, VoiceLessons, type LessonPorts } from '../voice-lessons.js';

function setup(overrides: Partial<LessonPorts> = {}) {
  const log: string[] = [];
  const ports: LessonPorts = {
    begin: vi.fn(async (key) => { log.push(`begin ${key}`); }),
    submit: vi.fn(async (_key, step: unknown) => { log.push(`submit ${(step as { id: string }).id}`); return 0; }),
    finish: vi.fn(async () => { log.push('finish'); return 2; }),
    close: vi.fn(async () => { log.push('close'); }),
    ...overrides,
  };
  return { lessons: new VoiceLessons(ports), ports, log };
}
const step = (id: string): string => JSON.stringify({ id, say: 'x', anchor: { type: 'board' }, ops: [] });

test('the lesson is begun once, steps are handed on in order, and the end waits for the last one', async () => {
  const { lessons, ports, log } = setup();
  lessons.step('c1', 'Loops', step('a'));
  lessons.step('c1', 'Loops', step('b'));
  const outcome = await lessons.finish('c1');
  expect(log).toEqual([`begin ${lessonKey('c1')}`, 'submit a', 'submit b', 'finish']);
  expect(ports.submit).toHaveBeenCalledWith(lessonKey('c1'), expect.objectContaining({ id: 'a', clear: 'step' }), 'Loops');
  expect(outcome).toEqual({ ok: true, steps: 2, refused: [] });
});

test('a step the shell refuses is reported with its reason, and the rest still play', async () => {
  const { lessons } = setup({
    submit: vi.fn(async (_key, raw: unknown) => {
      if ((raw as { id: string }).id === 'bad') throw new Error('step 2: a point is outside the board');
      return 0;
    }),
  });
  lessons.step('c1', null, step('a'));
  lessons.step('c1', null, step('bad'));
  lessons.step('c1', null, step('c'));
  expect(await lessons.finish('c1')).toEqual({ ok: true, steps: 2, refused: ['step 2: a point is outside the board'] });
});

test('a lesson where nothing was accepted fails, and is never finished natively', async () => {
  const { lessons, ports } = setup({ submit: vi.fn(async () => { throw new Error('too many ops'); }) });
  lessons.step('c1', null, step('a'));
  expect(await lessons.finish('c1')).toEqual({ ok: false, steps: 0, refused: ['too many ops'] });
  expect(ports.finish).not.toHaveBeenCalled();
});

test('an explain call that wrote no steps fails plainly', async () => {
  const { lessons } = setup();
  expect(await lessons.finish('c9')).toEqual({ ok: false, steps: 0, refused: [] });
});

test('a step that is not JSON is refused and does not stop the lesson', async () => {
  const { lessons } = setup();
  lessons.step('c1', null, '{not json');
  lessons.step('c1', null, step('a'));
  const outcome = await lessons.finish('c1');
  expect(outcome.ok).toBe(true);
  expect(outcome.refused).toHaveLength(1);
});

test('two lessons at once do not mix their steps', async () => {
  const { lessons } = setup();
  lessons.step('c1', null, step('a'));
  lessons.step('c2', null, step('x'));
  expect((await lessons.finish('c1')).steps).toBe(2);
  expect((await lessons.finish('c2')).steps).toBe(2);
});

test('closing never throws, even when the shell has forgotten the lesson', async () => {
  const { lessons } = setup({ close: vi.fn(async () => { throw new Error('gone'); }) });
  await expect(lessons.close('c1')).resolves.toBeUndefined();
});

const gate = <T = void>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

test('a lesson where every step was refused still gives the permission back', async () => {
  const { lessons, ports } = setup({ submit: vi.fn(async () => { throw new Error('bad'); }) });
  lessons.step('c1', null, step('a'), 'conv-1');
  expect((await lessons.finish('c1')).ok).toBe(false);
  expect(ports.close).toHaveBeenCalledTimes(1);
  expect(ports.close).toHaveBeenCalledWith(lessonKey('c1'));
});

test('aborting while the grant is still being given closes it once the grant lands, and no step is sent', async () => {
  const begun = gate();
  const { lessons, ports } = setup({ begin: vi.fn(() => begun.promise) });
  lessons.step('c1', null, step('a'));
  await flush();
  const first = lessons.abort('c1');
  const second = lessons.abort('c1');
  begun.resolve();
  await Promise.all([first, second]);
  expect(ports.submit).not.toHaveBeenCalled();
  expect(ports.close).toHaveBeenCalledTimes(1);
});

test('a late step after an abort never brings the grant back', async () => {
  const { lessons, ports } = setup();
  lessons.step('c1', null, step('a'));
  await flush();
  await lessons.abort('c1');
  lessons.step('c1', null, step('b'));
  await flush();
  expect(ports.begin).toHaveBeenCalledTimes(1);
  expect(ports.submit).toHaveBeenCalledTimes(1);
  expect(ports.close).toHaveBeenCalledTimes(1);
  expect(await lessons.finish('c1')).toMatchObject({ ok: false, steps: 0, refused: [], aborted: true });
  expect(ports.begin).toHaveBeenCalledTimes(1);
});

test('a late step after the lesson finished does not begin a new grant', async () => {
  const { lessons, ports } = setup();
  lessons.step('c1', null, step('a'));
  await lessons.finish('c1');
  lessons.step('c1', null, step('late'));
  await flush();
  expect(ports.begin).toHaveBeenCalledTimes(1);
});

test('cancelAll closes every lesson in progress', async () => {
  const { lessons, ports } = setup();
  lessons.step('c1', null, step('a'));
  lessons.step('c2', null, step('b'));
  await flush();
  await lessons.cancelAll();
  await lessons.cancelAll();
  expect(ports.close).toHaveBeenCalledTimes(2);
  expect(ports.close).toHaveBeenCalledWith(lessonKey('c1'));
  expect(ports.close).toHaveBeenCalledWith(lessonKey('c2'));
});

test('the owner seen on the first step is the one the grant is begun with', async () => {
  const { lessons, ports } = setup();
  lessons.step('c1', null, step('a'), 'conv-1');
  lessons.step('c1', null, step('b'), 'conv-2');
  await lessons.finish('c1');
  expect(ports.begin).toHaveBeenCalledWith(lessonKey('c1'), 'conv-1');
});

test('aborting while the native finish awaits yields no success and stops the lesson once', async () => {
  const native = gate<number>();
  const abort = vi.fn(async () => undefined);
  const { lessons, ports } = setup({ finish: vi.fn(() => native.promise), abort });
  lessons.step('c1', null, step('a'));
  const outcome = lessons.finish('c1');
  await flush();
  await lessons.abort('c1');
  native.resolve(1);
  expect(await outcome).toMatchObject({ ok: false, aborted: true });
  expect(abort).toHaveBeenCalledTimes(1);
  expect(abort).toHaveBeenCalledWith(lessonKey('c1'));
  expect(ports.close).not.toHaveBeenCalled();
});

test('a failing native finish is a failed outcome, never an accepted one, and the grant is released', async () => {
  const { lessons, ports } = setup({ finish: vi.fn(async () => { throw new Error('shell down'); }) });
  lessons.step('c1', null, step('a'));
  const outcome = await lessons.finish('c1');
  expect(outcome.ok).toBe(false);
  expect(outcome.refused).toContain('shell down');
  expect(ports.close).toHaveBeenCalledTimes(1);
});

test('aborting during the normal close asks for one scoped immediate abort', async () => {
  const closing = gate();
  const abort = vi.fn(async () => undefined);
  const { lessons } = setup({ close: vi.fn(() => closing.promise), abort });
  lessons.step('c1', null, step('a'));
  await lessons.finish('c1');
  const normal = lessons.close('c1');
  await flush();
  const first = lessons.abort('c1');
  const second = lessons.abort('c1');
  closing.resolve();
  await Promise.all([normal, first, second]);
  expect(abort).toHaveBeenCalledTimes(1);
  expect(abort).toHaveBeenCalledWith(lessonKey('c1'));
});

test('cancelAll also covers a finished lesson that is still being heard', async () => {
  const abort = vi.fn(async () => undefined);
  const { lessons } = setup({ abort });
  lessons.step('c1', null, step('a'));
  await lessons.finish('c1');
  await lessons.cancelAll();
  await lessons.cancelAll();
  expect(abort).toHaveBeenCalledTimes(1);
});

test('a repeated final event after a successful finish neither finishes natively nor answers again', async () => {
  const { lessons, ports } = setup();
  lessons.step('c1', null, step('a'));
  expect(await lessons.finish('c1')).toEqual({ ok: true, steps: 2, refused: [] });
  const repeat = await lessons.finish('c1');
  expect(repeat.ok).toBe(false);
  expect(repeat.aborted).toBe(true);
  expect(ports.finish).toHaveBeenCalledTimes(1);
});

test('a concurrent duplicate final event is suppressed too', async () => {
  const { lessons, ports } = setup();
  lessons.step('c1', null, step('a'));
  const [first, second] = await Promise.all([lessons.finish('c1'), lessons.finish('c1')]);
  expect(first.ok).toBe(true);
  expect(second).toMatchObject({ ok: false, aborted: true });
  expect(ports.finish).toHaveBeenCalledTimes(1);
});

test('tracked lessons are bounded: the oldest is cut short and never begun when too many are open', async () => {
  const { lessons, log } = setup();
  for (let i = 0; i < 17; i += 1) lessons.step(`c${i}`, null, step('a'));
  await new Promise((r) => setTimeout(r, 0));
  expect(log).not.toContain(`begin ${lessonKey('c0')}`);
  expect(log).toContain(`begin ${lessonKey('c1')}`);
  expect(log).toContain(`begin ${lessonKey('c16')}`);
  expect((await lessons.finish('c0')).aborted).toBe(true);
});

test('a burst evicts each old lesson before admitting the next, keeping sixteen active', async () => {
  const { lessons, ports } = setup();
  for (let i = 0; i < 40; i += 1) lessons.step(`c${i}`, null, step('a'));
  await flush();
  expect(ports.begin).toHaveBeenCalledTimes(16);
  expect(ports.begin).toHaveBeenCalledWith(lessonKey('c24'), null);
  expect((await lessons.finish('c23')).aborted).toBe(true);
});
