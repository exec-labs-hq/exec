import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canvasTurnScope, STOPPED_BEFORE_PROMPT, type ScopePorts } from '../agent/runtime/canvas-turn-scope.js';
import { arm, MockShapeError, native, RUN, SESSION } from './support/canvas-agent-native-mocks.js';

vi.mock('../../../platform/tauri/harness/canvases.js', async () => (await import('./support/canvas-agent-native-mocks.js')).canvasesModule());

const ports = (patch: Partial<ScopePorts> = {}): ScopePorts => ({
  threadId: 'thread-1', projectId: 'cp_1', effort: 'high',
  authority: () => true, allowClose: () => true, mayPrompt: () => true, prompt: (runId) => `prompt for ${runId}`, onBound: vi.fn(), ...patch,
});

beforeEach(() => arm());

describe('Canvas turn scope (new API specifications)', () => {
  it('unwraps ready and binds the run id before create returns', async () => {
    const order: string[] = [];
    const onBound = vi.fn(() => { order.push('bound'); });
    const { scope, owner } = canvasTurnScope(ports({ onBound }));
    const ready = await scope.create('codex', 'model');
    order.push('returned');
    expect(ready).toEqual({ op: 'session.ready', binding: { sessionId: SESSION } });
    expect(order).toEqual(['bound', 'returned']);
    expect(onBound).toHaveBeenCalledWith(RUN, SESSION);
    expect(owner).toMatchObject({ sessionId: SESSION, runId: RUN, closed: false, sent: false });
    expect(native.create).toHaveBeenCalledWith('thread-1', 'cp_1', 'codex', 'model');
  });

  it('captures a validated session id from a shape error before anything cleans it up', async () => {
    native.create.mockRejectedValueOnce(new MockShapeError('session-9'));
    const { scope, owner } = canvasTurnScope(ports());
    await expect(scope.create('codex', null)).rejects.toBeInstanceOf(MockShapeError);
    expect(owner).toMatchObject({ sessionId: 'session-9', runId: null });
    native.create.mockRejectedValueOnce(new MockShapeError(null));
    const other = canvasTurnScope(ports());
    await expect(other.scope.create('codex', null)).rejects.toBeInstanceOf(MockShapeError);
    expect(other.owner.sessionId).toBeNull();
  });

  it('treats a blank run id as a shape failure that still carries the session owner', async () => {
    native.create.mockResolvedValueOnce({ ready: { op: 'session.ready', binding: { sessionId: 'session-3' } }, runId: ' ' });
    const onBound = vi.fn();
    const { scope, owner } = canvasTurnScope(ports({ onBound }));
    await expect(scope.create('codex', null)).rejects.toMatchObject({ sessionId: 'session-3' });
    expect(owner.sessionId).toBe('session-3');
    expect(onBound).not.toHaveBeenCalled();
  });

  it('records ids but never binds or returns when authority is lost during create', async () => {
    const onBound = vi.fn();
    const { scope, owner } = canvasTurnScope(ports({ authority: () => false, onBound }));
    await expect(scope.create('codex', null)).rejects.toThrow(STOPPED_BEFORE_PROMPT);
    expect(owner).toMatchObject({ sessionId: SESSION, runId: RUN });
    expect(onBound).not.toHaveBeenCalled();
  });

  it('sends the memoised prompt exactly once and never when prompting is refused', async () => {
    const prompt = vi.fn((runId: string) => `prompt for ${runId}`);
    const { scope, owner } = canvasTurnScope(ports({ prompt }));
    await scope.create('codex', null);
    await scope.send(SESSION, 'ignored by design');
    expect(native.send).toHaveBeenCalledTimes(1);
    expect(native.send).toHaveBeenCalledWith('thread-1', 'cp_1', SESSION, `prompt for ${RUN}`, 'high');
    expect(owner.sent).toBe(true);
    await expect(scope.send(SESSION, 'again')).rejects.toThrow(STOPPED_BEFORE_PROMPT);
    expect(native.send).toHaveBeenCalledTimes(1);

    let allowed = false;
    const refused = canvasTurnScope(ports({ mayPrompt: () => allowed }));
    await refused.scope.create('codex', null);
    await expect(refused.scope.send(SESSION, '')).rejects.toThrow(STOPPED_BEFORE_PROMPT);
    expect(refused.owner.sent).toBe(false);
    expect(native.send).toHaveBeenCalledTimes(1);
    allowed = true;
    await refused.scope.send(SESSION, '');
    expect(native.send).toHaveBeenCalledTimes(2);
  });

  it('marks physical close only after native acknowledged it', async () => {
    const { scope, owner, closeNow } = canvasTurnScope(ports());
    await scope.create('codex', null);
    native.close.mockRejectedValueOnce(new Error('offline'));
    await expect(scope.close(SESSION)).rejects.toThrow('offline');
    expect(owner.closed).toBe(false);
    await closeNow();
    expect(owner.closed).toBe(true);
    expect(native.close).toHaveBeenCalledTimes(2);
    await closeNow(); // already closed: no further native call
    expect(native.close).toHaveBeenCalledTimes(2);
    expect(native.close).toHaveBeenLastCalledWith('thread-1', 'cp_1', SESSION);
  });

  it('makes no close call and claims no closure after the account retired', async () => {
    let allowed = true;
    const { scope, owner } = canvasTurnScope(ports({ allowClose: () => allowed }));
    await scope.create('codex', null);
    allowed = false;
    await expect(scope.close(SESSION)).rejects.toThrow();
    expect(native.close).not.toHaveBeenCalled();
    expect(owner.closed).toBe(false);
  });

  it('routes decisions through the Canvas respond command', async () => {
    const { scope } = canvasTurnScope(ports());
    await scope.respond?.(SESSION, 'req-1', { decision: 'allow' });
    expect(native.respond).toHaveBeenCalledWith('thread-1', 'cp_1', SESSION, 'req-1', { decision: 'allow' });
  });
});
