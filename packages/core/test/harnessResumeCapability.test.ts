/**
 * A resumed chat keeps its Exec tools.
 *
 * Exec's tools are offered only to a process holding a conversation capability, and a capability
 * reaches the agent only through the session request. A resume that could not carry one left every
 * chat that was reattached after a host restart or an idle retirement with no Exec tools at all.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  type AdapterSessionReady,
  type HarnessAdapter,
  type ResumeSessionRequest,
} from '../src/harness-host/adapter.js';
import { encodeFrame } from '../src/harness-host/codec.js';
import { HarnessHost } from '../src/harness-host/host.js';
import type { HarnessCapabilities, HarnessHostToHost } from '../src/harness-host/protocol.js';

const CAPABILITIES: HarnessCapabilities = {
  authentication: 'native_cli', modelSelection: 'none', commandDiscovery: 'none',
  executableCommands: false, approvals: 'none', persistentSessions: true,
  interrupt: true, questions: false, pluginsOrExtensions: false,
  terminalAssistantContract: 'optional', nativeReconciliation: 'none',
};

function setup() {
  const frames: HarnessHostToHost[] = [];
  const resumes: ResumeSessionRequest[] = [];
  const adapter: HarnessAdapter = {
    harnessId: 'fake', adapterVersion: 'fake/1',
    detect: async () => ({
      harnessId: 'fake', displayName: 'Fake', tier: 'A', detected: true,
      readiness: 'ready', adapterVersion: 'fake/1', capabilities: CAPABILITIES, configuration: [], models: [],
    }),
    create: async () => { throw new Error('a resume must not create'); },
    resume: async (request): Promise<AdapterSessionReady> => {
      resumes.push(request);
      return {
        session: {
          sessionId: request.sessionId, bindingGeneration: request.bindingGeneration,
          nativeSessionId: request.nativeSessionId, worktreePath: request.worktreePath, modelId: null,
        },
        capabilities: CAPABILITIES, commands: [], models: [],
      };
    },
    send: async () => {}, invokeCommand: async () => {}, respond: async () => {}, interrupt: async () => {},
    close: async () => {},
    probeConfiguration: async (targetId) => ({ id: targetId, title: 'Fake', kind: 'sign_in', satisfied: true }),
  };
  const host = new HarnessHost({
    hostVersion: 'test', adapters: [adapter],
    transport: { send: (frame) => { frames.push(frame); }, log: () => {} },
  });
  const resume = async (extra: Record<string, unknown>) => {
    const id = `resume-${frames.length}`;
    await host.handleLine(encodeFrame({
      t: 'request', id,
      payload: {
        op: 'session.resume', sessionId: 'conversation-1', threadId: 'thread-1', harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1', nativeSessionId: 'native-1', ...extra,
      },
    } as never));
    const reply = frames.find((frame) => frame.t === 'response' && frame.id === id);
    return reply?.t === 'response' ? reply : undefined;
  };
  return { resumes, resume };
}

test('a resumed session receives the capability the caller issued for it', async () => {
  const { resumes, resume } = setup();
  const reply = await resume({ mcpToken: 'IssuedForThisAttachment_-9' });
  assert.equal(reply?.ok, true);
  assert.equal(resumes[0]?.mcpToken, 'IssuedForThisAttachment_-9');
});

test('a resume without a capability still attaches, with none', async () => {
  const { resumes, resume } = setup();
  const reply = await resume({});
  assert.equal(reply?.ok, true);
  assert.equal(resumes[0]?.mcpToken, undefined);
});

test('a capability that is not a string is refused before any agent starts', async () => {
  const { resumes, resume } = setup();
  await resume({ mcpToken: 7 });
  assert.equal(resumes.length, 0);
});

test('a resume cannot become a canvas or tool-free session', async () => {
  const { resumes, resume } = setup();
  await resume({ mcpToken: 'IssuedForThisAttachment_-9', sessionMode: 'canvas_scoped' });
  assert.equal(resumes.length, 0);
});
