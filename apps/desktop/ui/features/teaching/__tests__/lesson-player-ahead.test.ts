/**
 * One line asked for ahead (feature: pipelined lesson narration): the next sentence is requested while
 * the current one is heard, so the voice runs on without a pause, and a stop by the person cuts it off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NarrationPhase } from '../../../platform/tauri/event-contract.js';
import type { LessonStepEvent, PresentRequest } from '../../../platform/tauri/teach.js';
import { LessonPlayer, type PlayerPorts } from '../runtime/lesson-player.js';

const TIMING = { startGuardMs: 1000, endGuardMs: 1000, holdMs: 500 };

function setup() {
  const log: string[] = [];
  let hear: (id: string, phase: NarrationPhase) => void = () => undefined;
  const presented: PresentRequest[] = [];
  const progress: Array<{ step: number; total: number } | null> = [];
  const ports: PlayerPorts = {
    narrate: vi.fn(async (id: string) => { log.push(`say ${id}`); }),
    onNarration: (handler) => { hear = handler; return () => undefined; },
    present: vi.fn(async (request: PresentRequest) => { presented.push(request); log.push(`draw ${request.index}`); return true; }),
    fade: vi.fn(async () => { log.push('fade'); }),
    grant: vi.fn(async (c: string) => { log.push(`grant ${c}`); }),
    stopped: vi.fn(async (c: string) => { log.push(`stopped ${c}`); }),
    revoke: vi.fn(async (c: string) => { log.push(`revoke ${c}`); }),
    now: () => Date.now(),
  };
  const player = new LessonPlayer(ports, (p) => progress.push(p), TIMING);
  player.connect();
  const event = (index: number, say = `Step ${index}.`): LessonStepEvent => ({
    conversationId: 'c1', lessonId: 'L1', index, title: index === 0 ? 'Lines' : null,
    step: { id: `s${index}`, say, anchor: { type: 'board' }, ops: [] },
  });
  return { player, ports, log, presented, progress, hear: (id: string, phase: NarrationPhase) => hear(id, phase), event };
}

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
afterEach(() => { vi.useRealTimers(); });

describe('asking ahead', () => {
  it('only one line is asked for ahead, and a step written later is asked for as soon as it arrives', async () => {
    const { player, log, hear, event } = setup();
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    hear('L1:0', 'started');
    await tick(10);
    player.step(event(1));
    player.step(event(2));
    await tick(10);
    expect(log.filter((entry) => entry.startsWith('say'))).toEqual(['say L1:0', 'say L1:1']);
    hear('L1:0', 'ended');
    hear('L1:1', 'started');
    await tick(10);
    expect(log.filter((entry) => entry.startsWith('say'))).toEqual(['say L1:0', 'say L1:1', 'say L1:2']);
  });

  it('the person pressing stop cuts the voice off', async () => {
    const { player, ports, hear, event } = setup();
    const interrupt = vi.fn();
    ports.interrupt = interrupt;
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    hear('L1:0', 'started');
    await tick(10);
    await player.stop();
    expect(interrupt).toHaveBeenCalledTimes(1);
  });
});
