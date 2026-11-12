import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NarrationPhase } from '../../../platform/tauri/event-contract.js';
import type { LessonStepEvent, PresentRequest } from '../../../platform/tauri/teach.js';
import { estimateSayMs } from '../model/estimate.js';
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

describe('playing a lesson', () => {
  it('says a step, draws when it becomes audible, and asks for the next while it is heard so there is no pause', async () => {
    const { player, log, hear, event, presented } = setup();
    await player.begin('c1');
    player.step(event(0));
    player.step(event(1));
    await tick(10);
    expect(log).toEqual(['grant c1', 'say L1:0']);
    hear('L1:0', 'started');
    await tick(10);
    expect(log).toEqual(['grant c1', 'say L1:0', 'draw 0', 'say L1:1']);
    expect(presented[0]).toMatchObject({ conversationId: 'c1', lessonId: 'L1', index: 0, startedAt: 1_000_000 + 10, sayMs: estimateSayMs('Step 0.'), title: 'Lines' });
    // The next line may already be audible before this one's end is reported: its drawing still waits for it.
    hear('L1:1', 'started');
    await tick(10);
    expect(log).not.toContain('draw 1');
    hear('L1:0', 'ended');
    await tick(10);
    expect(log.slice(-1)).toEqual(['draw 1']);
    expect(log.filter((entry) => entry === 'say L1:1')).toHaveLength(1);
  });

  it('the first mark is drawn when the voice is audible, not when the line was asked for', async () => {
    const { player, log, hear, event } = setup();
    await player.begin('c1');
    player.step(event(0));
    await tick(800);
    expect(log).not.toContain('draw 0');
    hear('L1:0', 'started');
    await tick(1);
    expect(log).toContain('draw 0');
  });

  it('a step that is never spoken is still shown, as a caption, and the lesson goes on at speaking pace', async () => {
    const { player, log, hear, event } = setup();
    await player.begin('c1');
    player.step(event(0, 'Quiet one.'));
    player.step(event(1));
    await tick(10);
    hear('L1:0', 'skipped');
    await tick(10);
    expect(log).toContain('draw 0');
    expect(log).not.toContain('say L1:1');
    await tick(estimateSayMs('Quiet one.'));
    expect(log).toContain('say L1:1');
  });

  it('a voice that never answers does not hold the lesson forever', async () => {
    const { player, log, event } = setup();
    await player.begin('c1');
    player.step(event(0, 'Hello.'));
    await tick(TIMING.startGuardMs + 10);
    expect(log).toContain('draw 0');
    player.step(event(1));
    await tick(estimateSayMs('Hello.') + TIMING.endGuardMs + 50);
    expect(log).toContain('say L1:1');
  });

  it('a rejected narration draws at once without waiting for startGuardMs', async () => {
    const { player, ports, log, event } = setup();
    vi.mocked(ports.narrate).mockRejectedValueOnce(new Error('voice unavailable'));
    await player.begin('c1');
    player.step(event(0, 'Instant caption.'));
    await tick(10);
    expect(log).toContain('draw 0');
  });

  it('reports which step is playing, out of how many are known so far', async () => {
    const { player, progress, event, hear } = setup();
    await player.begin('c1');
    player.step(event(0));
    player.step(event(1));
    await tick(10);
    expect(progress.at(-1)).toEqual({ step: 1, total: 1 });
    hear('L1:0', 'started'); hear('L1:0', 'ended');
    await tick(10);
    expect(progress.at(-1)).toEqual({ step: 2, total: 2 });
  });

  it('ignores steps for a conversation it was not asked to teach, and steps from a second lesson', async () => {
    const { player, log, event } = setup();
    await player.begin('c1');
    player.step({ ...event(0), conversationId: 'other' });
    player.step(event(0));
    player.step({ ...event(1), lessonId: 'L2' });
    await tick(10);
    expect(log.filter((l) => l.startsWith('say'))).toEqual(['say L1:0']);
  });
});

describe('the end of a lesson', () => {
  it('lets it be seen, fades it, and only then lets a result be spoken', async () => {
    const { player, log, hear, event } = setup();
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    hear('L1:0', 'started'); hear('L1:0', 'ended');
    player.lessonEnded({ conversationId: 'c1', lessonId: 'L1', steps: 1 });
    let spoken = false;
    void player.settled('c1').then(() => { spoken = true; });
    await tick(TIMING.holdMs - 10);
    expect(spoken).toBe(false);
    await tick(20);
    expect(log.slice(-1)).toEqual(['fade']);
    expect(spoken).toBe(true);
  });

  it('a turn with no lesson never holds a result back', async () => {
    const { player } = setup();
    await player.begin('c1');
    await expect(player.settled('c1')).resolves.toBeUndefined();
    await expect(player.settled('unknown')).resolves.toBeUndefined();
  });

  it('when the turn ends without explain_end the lesson winds up anyway, then the permission is taken back', async () => {
    const { player, log, hear, event } = setup();
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    hear('L1:0', 'started'); hear('L1:0', 'ended');
    const finished = player.finish('c1');
    await tick(TIMING.holdMs + 50);
    await finished;
    expect(log.slice(-2)).toEqual(['fade', 'revoke c1']);
    expect(player.active).toBe(false);
  });
});

describe('stopping', () => {
  it('speaking over a line stops the lesson without cutting the person off: the agent is told, marks fade, nothing more is said', async () => {
    const { player, ports, log, hear, event } = setup();
    const interrupt = vi.fn();
    ports.interrupt = interrupt;
    await player.begin('c1');
    player.step(event(0));
    player.step(event(1));
    await tick(10);
    hear('L1:0', 'started');
    await tick(10);
    hear('L1:0', 'interrupted');
    hear('L1:1', 'skipped');
    await tick(10);
    expect(log.slice(-2).sort()).toEqual(['fade', 'stopped c1']);
    // The person is talking: the voice already stopped, and their turn must not be touched.
    expect(interrupt).not.toHaveBeenCalled();
    await tick(5000);
    expect(log).not.toContain('draw 1');
    player.step(event(2));
    await tick(10);
    expect(log).not.toContain('say L1:2');
  });


  it('stopping while waiting for a line wakes it at once and releases anyone waiting for the result', async () => {
    const { player, log, event } = setup();
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    let released = false;
    void player.settled('c1').then(() => { released = true; });
    await player.stop();
    await tick(1);
    expect(released).toBe(true);
    expect(log).toContain('stopped c1');
    await player.stop();
    expect(log.filter((l) => l === 'stopped c1')).toHaveLength(1);
  });

  it('beginning for another conversation stops the lesson in the first', async () => {
    const { player, log, event } = setup();
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    await player.begin('c2');
    expect(log).toContain('stopped c1');
    expect(log).toContain('grant c2');
  });

  it('beginning a new turn in the same conversation stops the active lesson and interrupts speech', async () => {
    const { player, ports, log, event } = setup();
    ports.interrupt = vi.fn(() => { log.push('interrupt'); });
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    await player.begin('c1');
    expect(log).toContain('interrupt');
    expect(log).toContain('stopped c1');
  });
});

describe('grants never outlive their lesson', () => {
  it('passes the owning conversation to the grant', async () => {
    const { player, ports } = setup();
    await player.begin('voice-lesson:k', 'conv-9');
    expect(ports.grant).toHaveBeenCalledWith('voice-lesson:k', 'conv-9');
  });

  it('finishing while the grant is still being given revokes it and starts no session', async () => {
    const { player, ports, log, event } = setup();
    let land: () => void = () => undefined;
    ports.grant = vi.fn(() => new Promise<void>((resolve) => { land = resolve; }));
    const begun = player.begin('c1');
    await player.finish('c1');
    land();
    await begun;
    expect(log).toContain('revoke c1');
    player.step(event(0));
    await tick(10);
    expect(log).not.toContain('say L1:0');
  });

  it('disposing stops the lesson and revokes its grant', async () => {
    const { player, log, event } = setup();
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    await player.dispose();
    expect(log).toContain('stopped c1');
    expect(log.slice(-1)).toEqual(['revoke c1']);
    expect(player.active).toBe(false);
  });
});

describe('scoped abort', () => {
  it('aborting an old key never stops the lesson under a new key', async () => {
    const { player, ports, log, event } = setup();
    await player.begin('old');
    await player.begin('c1');
    await player.abort('old');
    player.step(event(0));
    await tick(10);
    expect(log).toContain('say L1:0');
    expect(ports.revoke).not.toHaveBeenCalledWith('c1');
    expect(player.active).toBe(true);
  });

  it('aborting the current key stops speech now and revokes it', async () => {
    const { player, log, event } = setup();
    await player.begin('c1');
    player.step(event(0));
    await tick(10);
    await player.abort('c1');
    expect(log).toContain('stopped c1');
    expect(log.slice(-1)).toEqual(['revoke c1']);
    expect(player.active).toBe(false);
  });

  it('aborting while its grant is in flight revokes it and starts no session', async () => {
    const { player, ports, log, event } = setup();
    let land: () => void = () => undefined;
    ports.grant = vi.fn(() => new Promise<void>((resolve) => { land = resolve; }));
    const begun = player.begin('c1');
    await player.abort('c1');
    land();
    await begun;
    expect(log).toContain('revoke c1');
    player.step(event(0));
    await tick(10);
    expect(log).not.toContain('say L1:0');
  });
});
