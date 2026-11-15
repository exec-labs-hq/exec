import { describe, expect, test, vi } from 'vitest';

import { LessonVoice } from '../runtime/lesson-voice.js';

const flush = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
const ports = () => ({ narrate: vi.fn(async (_id: string, _text: string) => undefined), interrupt: vi.fn() });

describe('LessonVoice', () => {
  test('a lesson is spoken only while an open spoken request has allowed its authoring turn', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    expect(voice.conductorFor('t:1#0/0', 'c1')).toBeNull();

    await voice.begin('c1', 'r1');
    expect(voice.conductorFor('t:1#0/0', 'c1')).toBeNull();
    voice.allowTurn('c1', 'r1', 't');
    expect(voice.conductorFor('t:1#0/0', 'c1')).not.toBeNull();
    expect(voice.conductorFor('other:1#0/0', 'c1')).toBeNull();
    expect(voice.conductorFor('t:2#0/0', 'c2')).toBeNull();
    expect(voice.conductorFor('t:3#0/0', null)).toBeNull();
  });

  test('nothing is spoken before a voice is attached, or after it is detached', async () => {
    const voice = new LessonVoice();
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 'k');
    expect(voice.conductorFor('k:1#0/0', 'c1')).toBeNull();

    const detach = voice.attach(ports());
    const conductor = voice.conductorFor('k:1#0/0', 'c1');
    detach();
    expect(conductor?.getState().stopped).toBe(true);
    expect(voice.conductorFor('k:2#0/0', 'c1')).toBeNull();
  });

  test('a lesson keeps its conductor when its request is over, so a view that remounts neither restarts nor falls silent', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 'k');
    const first = voice.conductorFor('k:1#0/0', 'c1');
    first?.update(['One.'], false);
    void voice.finish('c1', 'r1');
    expect(voice.conductorFor('k:1#0/0', 'c1')).toBe(first);
    expect(voice.conductorFor('k:2#0/0', 'c1')).toBeNull();
  });

  test('a result waits for the lesson to be heard, and finishing winds the lesson up', async () => {
    const voice = new LessonVoice();
    const attached = ports();
    voice.attach(attached);
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 'k');
    const conductor = voice.conductorFor('k:1#0/0', 'c1')!;
    conductor.update(['One.'], false);
    await flush();

    let settled = false;
    void voice.settled('c1').then(() => { settled = true; });
    await flush();
    expect(settled).toBe(false);

    let finished = false;
    void voice.finish('c1', 'r1').then(() => { finished = true; });
    await flush();
    expect(finished).toBe(false);

    conductor.stop();
    await flush();
    expect(settled).toBe(true);
    expect(finished).toBe(true);
  });

  test('settled resolves at once for a conversation with no lesson', async () => {
    const voice = new LessonVoice();
    await expect(voice.settled('nothing')).resolves.toBeUndefined();
  });

  test('progress follows the lesson being heard and clears when it is over', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 'k');
    const conductor = voice.conductorFor('k:1#0/0', 'c1')!;
    const listener = vi.fn();
    voice.subscribe(listener);
    expect(voice.getProgress()).toBeNull();

    conductor.update(['One.', 'Two.'], false);
    await flush();
    voice.hear('k:1#0/0:0', 'started');
    await flush();
    expect(voice.getProgress()).toEqual({ step: 1, total: 2 });

    conductor.stop();
    expect(voice.getProgress()).toBeNull();
    expect(listener).toHaveBeenCalled();
  });

  test('does not report Teaching progress on the call pill when a scene line was skipped', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 'k');
    const conductor = voice.conductorFor('k:1#0/0', 'c1')!;

    conductor.update(['One.', 'Two.'], false);
    await flush();
    voice.hear('k:1#0/0:0', 'skipped');
    await flush();
    expect(conductor.getState().current).toBe(0);
    expect(voice.getProgress()).toBeNull();
  });

  test('stopAll ends every lesson, cuts the voice only when asked, and closes the door to new ones', async () => {
    const voice = new LessonVoice();
    const attached = ports();
    voice.attach(attached);
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 'k');
    const conductor = voice.conductorFor('k:1#0/0', 'c1')!;
    voice.stopAll(false);
    expect(attached.interrupt).not.toHaveBeenCalled();
    expect(conductor.getState().stopped).toBe(true);
    expect(voice.conductorFor('k:2#0/0', 'c1')).toBeNull();

    await voice.begin('c2', 'r2');
    voice.allowTurn('c2', 'r2', 'k2');
    const other = voice.conductorFor('k2:1#0/0', 'c2')!;
    voice.stopAll();
    expect(other.getState().stopped).toBe(true);
    expect(attached.interrupt).toHaveBeenCalled();
  });

  test('only a bounded number of lessons are kept, and the oldest is stopped', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 'k');
    const first = voice.conductorFor('k:0#0/0', 'c1')!;
    for (let i = 1; i <= 16; i += 1) voice.conductorFor(`k:${i}#0/0`, 'c1');
    expect(first.getState().stopped).toBe(true);
  });

  test('evicts an idle finished lesson ahead of an older lesson that is still speaking', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 'k');

    const activeOldest = voice.conductorFor('k:0#0/0', 'c1')!;
    activeOldest.update(['Still speaking.'], false);
    await flush();
    voice.hear('k:0#0/0:0', 'started');
    await flush();

    const finishedIdle = voice.conductorFor('k:1#0/0', 'c1')!;
    finishedIdle.update(['Already done.'], true);
    await flush();
    voice.hear('k:1#0/0:0', 'started');
    await flush();
    voice.hear('k:1#0/0:0', 'ended');
    await flush();
    expect(finishedIdle.idle).toBe(true);

    for (let i = 2; i <= 16; i += 1) {
      const c = voice.conductorFor(`k:${i}#0/0`, 'c1')!;
      c.update([`Line ${i}.`], false);
    }

    expect(activeOldest.getState().stopped).toBe(false);
    expect(voice.conductorFor('k:0#0/0', 'c1')).toBe(activeOldest);
  });

  test('reset stops active conductors, unsubscribes listeners, and clears retained lessons on sign-out', async () => {
    const voice = new LessonVoice();
    const p = ports();
    voice.attach(p);
    await voice.begin('c1', 'r1');
    voice.allowTurn('c1', 'r1', 't1');
    const c = voice.conductorFor('t1:m1#0/0', 'c1')!;
    c.update(['Hello.'], false);
    await flush();
    voice.hear('t1:m1#0/0:0', 'started');
    await flush();
    expect(voice.getProgress()).toEqual({ step: 1, total: 1 });

    voice.reset();
    expect(p.interrupt).not.toHaveBeenCalled();
    expect(c.getState().stopped).toBe(true);
    expect(voice.getProgress()).toBeNull();
    expect(voice.conductorFor('t1:m1#0/0', 'c1')).toBeNull();
  });
});
