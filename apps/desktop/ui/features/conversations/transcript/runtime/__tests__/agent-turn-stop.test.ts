import { beforeEach, expect, test, vi } from 'vitest';
import type { HarnessEventEnvelope } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TurnScope } from '../../model/agent-turn.js';
import { startAgentTurn } from '../agent-turn.js';

const events = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('../../../../../platform/tauri/harness/events.js', () => ({ onHarnessEvent: events.listen }));
let emit: (event: HarnessEventEnvelope['event']) => void;
let scope: TurnScope;
beforeEach(() => {
  events.listen.mockReset();
  events.listen.mockImplementation(async (listener: (event: HarnessEventEnvelope) => void) => {
    emit = event => listener({ sessionId: 'session', event } as HarnessEventEnvelope);
    return vi.fn();
  });
  scope = {
    create: vi.fn().mockResolvedValue({ binding: { sessionId: 'session' } }),
    send: vi.fn().mockResolvedValue({ op: 'acknowledged' }),
    close: vi.fn().mockResolvedValue({ op: 'acknowledged' }),
  };
});

test('a requested stop remains stopped when native close emits interruption before acknowledging', async () => {
  scope.close = vi.fn(async () => {
    emit({ kind: 'turn', status: 'interrupted', nativeTurnId: 'turn' });
    return { op: 'acknowledged' as const };
  });
  const handle = await startAgentTurn(scope, 'codex', 'default', 'Task');
  await handle.stop();
  expect(await handle.settled).toEqual({ kind: 'stopped' });
  expect(handle.isClosed()).toBe(true);
  expect(scope.close).toHaveBeenCalledOnce();
});

test('an unrequested interruption remains a failure rather than claiming the person stopped it', async () => {
  const handle = await startAgentTurn(scope, 'codex', 'default', 'Task');
  emit({ kind: 'turn', status: 'interrupted', nativeTurnId: 'turn' });
  expect(await handle.settled).toEqual({ kind: 'failed', message: "The agent couldn't finish. Try again." });
});

test('a stop cannot report success when native cleanup fails', async () => {
  scope.close = vi.fn(async () => {
    emit({ kind: 'turn', status: 'interrupted', nativeTurnId: 'turn' });
    throw new Error('close failed');
  });
  const handle = await startAgentTurn(scope, 'codex', 'default', 'Task');
  await expect(handle.stop()).rejects.toThrow("Exec couldn't stop the agent. Try again.");
  expect(await handle.settled).toMatchObject({ kind: 'uncontrolled' });
  expect(handle.isClosed()).toBe(false);
});
