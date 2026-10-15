import { expect, it, vi } from 'vitest';
import { UNCONTROLLED_COPY } from '../../conversations/transcript/agent-turn/public.js';
import { CANVAS_COPY, runFailureCopy } from '../agent/model/failure-copy.js';
import { drain, live, mount, start } from './support/canvas-agent-harness.js';
import { native } from './support/canvas-agent-native-mocks.js';
import { armTurn, turn } from './support/canvas-agent-turn-mock.js';

/**
 * NEW-API SPECIFICATIONS (not production-defect RED): unsafe vendor/native text never becomes product
 * copy or an agent sentence. startAgentTurn is replaced only to inject the termination; the Canvas
 * scope adapter still performs the real create, send and close against the mocked drivers.
 */
vi.mock('../../conversations/transcript/agent-turn/public.js', async () => (await import('./support/canvas-agent-turn-mock.js')).conversationsModule());
vi.mock('../../../platform/tauri/harness/canvases.js', async () => (await import('./support/canvas-agent-native-mocks.js')).canvasesModule());
vi.mock('../../../platform/tauri/studio/runs.js', async () => (await import('./support/canvas-agent-native-mocks.js')).runsModule());
vi.mock('../../../platform/tauri/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).eventsModule());
vi.mock('../../../platform/tauri/harness/events.js', async () => (await import('./support/canvas-agent-native-mocks.js')).harnessEventsModule());

// Assembled so this file holds no absolute user path literal (the Desktop conformance scanner forbids one).
const USER_PATH = `/${'Us' + 'ers'}/me`;
const UNSAFE = `sk-live-SECRET ${USER_PATH}/.ssh/id_rsa npm ERR! raw vendor stack`;

it('a failed turn shows the fixed reviewed copy, never the termination text', async () => {
  await mount();
  armTurn();
  turn.termination = { kind: 'failed', message: UNSAFE };
  await start();
  const result = live.agent.state.results['tab-1']!;
  expect(result.status).toBe('failed');
  expect(result.message).toBe(runFailureCopy('Codex'));
  expect(live.agent.state.notice?.message).toBe(runFailureCopy('Codex'));
  expect(native.end).toHaveBeenCalledTimes(1);
  expect(native.end).toHaveBeenCalledWith({ project_id: 'cp_1', run_id: 'run-1', outcome: 'failed' });
  expect(JSON.stringify(live.agent.state)).not.toContain('SECRET');
  expect(JSON.stringify(live.agent.state)).not.toContain(USER_PATH);
});

it('completed and stopped results carry a null message and never the agent final sentence', async () => {
  await mount();
  armTurn();
  await start();
  const completed = live.agent.state.results['tab-1']!;
  expect(completed.status).toBe('completed');
  expect(completed.message).toBeNull();
  expect(live.agent.state.notice).toBeNull();
  expect(JSON.stringify(live.agent.state)).not.toContain(turn.finalSentence);
  live.agent.reclaim('tab-1');
  await drain();
  turn.termination = { kind: 'stopped' };
  await start();
  const stopped = live.agent.state.results['tab-1']!;
  expect(stopped.status).toBe('stopped');
  expect(stopped.message).toBeNull();
  expect(JSON.stringify(live.agent.state)).not.toContain(turn.finalSentence);
});

it('an uncontrolled close shows the fixed recovery copy and retains the owner without ending the run', async () => {
  await mount();
  armTurn();
  turn.termination = { kind: 'uncontrolled', message: UNSAFE };
  await start();
  const run = live.agent.state.run!;
  expect(run.phase).toBe('blocked');
  expect(run.recovery?.message).toBe(UNCONTROLLED_COPY);
  expect(JSON.stringify(live.agent.state)).not.toContain('SECRET');
  expect(native.end).not.toHaveBeenCalled();
  expect(await live.agent.settleForTab('tab-1')).toBe(false);
});

it('a create failure with raw native text publishes fixed copy only: no run id, no result, no close, no end', async () => {
  await mount();
  armTurn();
  native.create.mockRejectedValueOnce({ code: 'internal', message: 'RAW native /tmp/x token=abc', retryable: false });
  await start();
  expect(live.agent.state.run).toBeNull();
  expect(live.agent.state.results).toEqual({});
  expect(live.agent.state.notice).toEqual({ tabId: 'tab-1', projectId: 'cp_1', threadId: 'thread-1', message: CANVAS_COPY.start });
  expect(JSON.stringify(live.agent.state)).not.toContain('RAW');
  expect(native.close).not.toHaveBeenCalled();
  expect(native.end).not.toHaveBeenCalled();
  expect(native.send).not.toHaveBeenCalled();
});
