import { describe, expect, it, vi } from 'vitest';

import { LessonPlayer, type PlayerPorts } from '../runtime/lesson-player.js';

function setup() {
  const log: string[] = [];
  const ports: PlayerPorts = {
    narrate: vi.fn(async () => undefined),
    onNarration: () => () => undefined,
    present: vi.fn(async () => true),
    fade: vi.fn(async () => undefined),
    grant: vi.fn(async (c: string) => { log.push(`grant ${c}`); }),
    stopped: vi.fn(async (c: string) => { log.push(`stopped ${c}`); }),
    revoke: vi.fn(async (c: string) => { log.push(`revoke ${c}`); }),
    now: () => Date.now(),
  };
  const player = new LessonPlayer(ports, () => undefined, { startGuardMs: 1000, endGuardMs: 1000, holdMs: 500 });
  return { player, ports, log };
}

describe('replacing a lesson', () => {
  it('beginning B after A revokes exactly A and keeps B granted', async () => {
    const { player, log } = setup();
    await player.begin('A');
    await player.begin('B');
    expect(log.filter((l) => l.startsWith('revoke'))).toEqual(['revoke A']);
    expect(log.indexOf('revoke A')).toBeLessThan(log.indexOf('grant B'));
    await player.finish('B');
    expect(log.filter((l) => l === 'revoke B')).toHaveLength(1);
  });

  it('many replacements leave only the last grant outstanding', async () => {
    const { player, log } = setup();
    for (let i = 0; i < 10; i += 1) await player.begin(`k${i}`);
    const granted = log.filter((l) => l.startsWith('grant')).map((l) => l.slice(6));
    const revoked = log.filter((l) => l.startsWith('revoke')).map((l) => l.slice(7));
    expect(granted.filter((k) => !revoked.includes(k))).toEqual(['k9']);
  });

  it('concurrent begins leave only the last grant outstanding', async () => {
    const { player, log } = setup();
    await Promise.all([player.begin('A'), player.begin('B'), player.begin('C')]);
    const granted = log.filter((l) => l.startsWith('grant')).map((l) => l.slice(6));
    const revoked = log.filter((l) => l.startsWith('revoke')).map((l) => l.slice(7));
    expect(granted.filter((k) => !revoked.includes(k))).toEqual(['C']);
  });
});
