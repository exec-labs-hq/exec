import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { LessonConductor, MAX_SCENES, type ConductorPorts } from '../runtime/lesson-conductor.js';
import { NarrationLines } from '../runtime/narration-lines.js';

const flush = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

function setup(timing = { startGuardMs: 1_000, endGuardMs: 1_000 }) {
  const narration = new NarrationLines();
  const ports = { narrate: vi.fn(async (_id: string, _text: string) => undefined), interrupt: vi.fn() } satisfies ConductorPorts;
  const conductor = new LessonConductor('L', ports, narration, timing);
  const say = async (index: number, phase: 'started' | 'ended' | 'interrupted' | 'skipped'): Promise<void> => {
    narration.hear(`L:${index}`, phase);
    await flush();
  };
  return { conductor, ports, say };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('LessonConductor', () => {
  test('a scene is shown only once its sentence is audible, never when it is merely asked for', async () => {
    const { conductor, ports, say } = setup();
    conductor.update(['One.', 'Two.'], false);
    await flush();
    expect(ports.narrate).toHaveBeenCalledWith('L:0', 'One.');
    expect(conductor.getState().current).toBe(-1);

    await say(0, 'started');
    expect(conductor.getState().current).toBe(0);
  });

  test('the next sentence is asked for while the current one is being heard, so the voice runs on', async () => {
    const { conductor, ports, say } = setup();
    conductor.update(['One.', 'Two.', 'Three.'], false);
    await flush();
    expect(ports.narrate).toHaveBeenCalledTimes(1);

    await say(0, 'started');
    expect(ports.narrate.mock.calls.map((call) => call[0])).toEqual(['L:0', 'L:1']);

    await say(0, 'ended');
    await say(1, 'started');
    expect(conductor.getState().current).toBe(1);
    expect(ports.narrate.mock.calls.map((call) => call[0])).toEqual(['L:0', 'L:1', 'L:2']);
  });

  test('scenes still being written are not spoken until they are handed on, and a repeat changes nothing', async () => {
    const { conductor, ports, say } = setup();
    conductor.update(['One.'], false);
    conductor.update(['One.'], false);
    await flush();
    await say(0, 'started');
    await say(0, 'ended');
    expect(ports.narrate).toHaveBeenCalledTimes(1);

    conductor.update(['One.', 'Two.'], false);
    await flush();
    expect(ports.narrate.mock.calls.map((call) => call[0])).toEqual(['L:0', 'L:1']);
  });

  test('a lesson speaks no more scenes than the call pill can count', async () => {
    const { conductor } = setup();
    conductor.update(Array.from({ length: MAX_SCENES + 5 }, (_, n) => `Line ${n}.`), true);
    await flush();
    expect(conductor.getState().total).toBe(MAX_SCENES);
  });

  test('settled waits for the last sentence and for the lesson to be finished', async () => {
    const { conductor, say } = setup();
    let settled = false;
    void conductor.settled().then(() => { settled = true; });
    conductor.update(['One.'], false);
    await flush();
    await say(0, 'started');
    await say(0, 'ended');
    expect(settled).toBe(false);

    conductor.close();
    await flush();
    expect(settled).toBe(true);
  });

  test('a person speaking over a sentence ends the lesson without cutting the voice they interrupted', async () => {
    const { conductor, ports, say } = setup();
    conductor.update(['One.', 'Two.'], true);
    await flush();
    await say(0, 'started');
    await say(0, 'interrupted');
    expect(conductor.getState().stopped).toBe(true);
    expect(ports.interrupt).not.toHaveBeenCalled();
  });

  test('stopping cuts the voice, wakes everything waiting and ignores what comes after', async () => {
    const { conductor, ports, say } = setup();
    conductor.update(['One.', 'Two.'], false);
    await flush();
    await say(0, 'started');
    expect(conductor.getState().audible).toBe(true);
    const settled = conductor.settled();
    conductor.stop();
    await settled;
    expect(ports.interrupt).toHaveBeenCalledOnce();
    expect(conductor.getState()).toEqual({ current: 0, total: 2, audible: false, stopped: true });

    conductor.update(['One.', 'Two.', 'Three.'], true);
    await say(1, 'started');
    expect(conductor.getState().current).toBe(0);
  });

  test('a sentence the voice never says is shown anyway after the guard, and the lesson moves on', async () => {
    const { conductor, ports, say } = setup();
    conductor.update(['One.', 'Two.'], true);
    await flush();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(conductor.getState().current).toBe(0);

    await say(0, 'skipped');
    await vi.advanceTimersByTimeAsync(1_200);
    await flush();
    expect(ports.narrate.mock.calls.map((call) => call[0])).toContain('L:1');
  });

  test('a voice that refuses a line does not hang the lesson', async () => {
    const { conductor, ports } = setup();
    ports.narrate.mockRejectedValueOnce(new Error('no voice'));
    conductor.update(['One.'], true);
    await flush();
    await vi.advanceTimersByTimeAsync(1_200);
    await flush();
    expect(conductor.getState().current).toBe(0);
    expect(conductor.idle).toBe(true);
  });

  test('listeners hear of a change in the state, and not after they unsubscribe', async () => {
    const { conductor, say } = setup();
    const listener = vi.fn();
    const off = conductor.subscribe(listener);
    conductor.update(['One.'], false);
    await flush();
    await say(0, 'started');
    expect(listener).toHaveBeenCalled();
    off();
    listener.mockClear();
    conductor.stop();
    expect(listener).not.toHaveBeenCalled();
  });

  test('marks state.stopped when a closed lesson finishes naturally and cleans up timed-out abort closures', async () => {
    const { conductor, ports, say } = setup();
    conductor.update(['First.', 'Second.'], true);
    await flush();

    await say(0, 'started');
    await say(0, 'skipped');
    await vi.advanceTimersByTimeAsync(1_200);
    await flush();

    await say(1, 'started');
    await say(1, 'ended');
    await flush();

    expect(conductor.idle).toBe(true);
    expect(conductor.getState().stopped).toBe(true);
    expect(ports.interrupt).not.toHaveBeenCalled();
    expect(conductor.pendingAbortCount).toBe(0);
  });

  test('a blank say never calls narrate while still advancing through the scene', async () => {
    const { conductor, ports, say } = setup();
    conductor.update(['   ', '<b></b>', 'Spoken third.'], true);
    await flush();
    expect(ports.narrate).not.toHaveBeenCalled();
    expect(conductor.getState().current).toBe(0);

    await vi.advanceTimersByTimeAsync(1_200);
    await flush();
    expect(ports.narrate).not.toHaveBeenCalled();
    expect(conductor.getState().current).toBe(1);

    await vi.advanceTimersByTimeAsync(1_200);
    await flush();
    expect(ports.narrate).toHaveBeenCalledTimes(1);
    expect(ports.narrate).toHaveBeenCalledWith('L:2', 'Spoken third.');
    await say(2, 'started');
    await say(2, 'ended');
    await flush();
    expect(conductor.idle).toBe(true);
  });
});
