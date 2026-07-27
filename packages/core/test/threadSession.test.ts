import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultConfig } from '../src/config.js';
import { ThreadSession } from '../src/core/threadSession.js';
import { TraceLogger } from '../src/core/traceLogger.js';
import { CoreRuntime } from '../src/sidecar/runtime.js';

test('thread sessions isolate cwd, memory scope, snapshot identity, and trace identity', () => {
  const cwd = join(tmpdir(), 'exec-thread-session-cwd');
  const otherCwd = join(tmpdir(), 'exec-thread-session-other-cwd');
  const sessionId = 'conversation-123';
  const config = { ...defaultConfig(), cwd };
  const runtime = new CoreRuntime({
    config,
    engine: {} as never,
    voice: {} as never,
    inference: {} as never,
    providers: [],
  });
  const logger = new TraceLogger(join(tmpdir(), 'exec-thread-session-test.jsonl'), {
    sessionId,
    brain: config.brain,
    voiceConfig: {},
  });
  const session = new ThreadSession({ runtime, sessionId, cwd, logger, title: 'Test' });
  const otherId = 'conversation-456';
  const other = new ThreadSession({
    runtime,
    sessionId: otherId,
    cwd: otherCwd,
    logger: new TraceLogger(join(tmpdir(), 'exec-thread-session-other-test.jsonl'), {
      sessionId: otherId,
      brain: config.brain,
      voiceConfig: {},
    }),
  });

  assert.equal(session.cwd, cwd);
  assert.equal(session.sessionId, sessionId);
  assert.equal(session.kernel.sessionId, sessionId);
  assert.equal(session.snapshot().cwd, cwd);
  assert.equal(session.snapshot().sessionId, sessionId);
  assert.equal(session.kernel.context.memoryScope.workspaceId, cwd);
  assert.equal(session.kernel.context.memoryScope.sessionId, sessionId);
  assert.equal(other.kernel.context.memoryScope.workspaceId, otherCwd);
  assert.equal(other.kernel.context.memoryScope.sessionId, otherId);
  assert.notEqual(session.snapshot().cwd, other.snapshot().cwd);
});
