import assert from 'node:assert/strict';
import test from 'node:test';
import type * as acp from '@agentclientprotocol/sdk';
import type { AdapterEvent } from '../src/harness-host/adapter.js';
import type { AcpConnectionCallbacks } from '../src/harness-host/packs/acp/acpSessionSetup.js';
import { reviewAdapter, reviewRequest } from './support/acpReviewFixtures.js';

for (const protocol of ['v1', 'v2'] as const) {
  test(`REV-008 loadSession suppresses history but retains metadata for ${protocol}`, async () => {
    let callbacks!: AcpConnectionCallbacks;
    const events: AdapterEvent[] = [];
    const adapter = reviewAdapter({
      dialect: { resumePreference: 'load' }, onEvent: (event) => events.push(event),
      onCallbacks: (value) => { callbacks = value; },
      client: {
        initializeResult: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
        loadSession: async () => {
          for (const kind of ['agent_message_chunk', 'user_message_chunk', 'agent_thought_chunk']) {
            await callbacks.onSessionUpdate({ sessionId: 'saved', update: { sessionUpdate: kind,
              messageId: 'historical', content: { type: 'text', text: 'OLD HISTORY' },
            } } as acp.SessionNotification);
          }
          await callbacks.onSessionUpdate({ sessionId: 'saved', update: { sessionUpdate: 'tool_call',
            toolCallId: 'old-tool', title: 'Historical edit', status: 'in_progress', kind: 'edit',
          } });
          await callbacks.onSessionUpdate({ sessionId: 'saved', update: { sessionUpdate: 'tool_call_update',
            toolCallId: 'old-tool', status: 'completed',
          } });
          await callbacks.onSessionUpdate({ sessionId: 'saved', update: { sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: 'help', description: 'Help' }],
          } });
          await callbacks.onSessionUpdate({ sessionId: 'saved', update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } });
          return {};
        },
        prompt: async () => {
          await callbacks.onSessionUpdate({ sessionId: 'saved', update: { sessionUpdate: 'agent_message_chunk',
            messageId: 'live', content: { type: 'text', text: 'LIVE REPLY' },
          } });
          return { stopReason: 'end_turn' };
        },
      },
    });
    const ready = await adapter.resume({ ...reviewRequest, nativeSessionId: 'saved', transcriptProtocol: protocol });
    adapter.bound(ready.session);
    try {
      assert.equal(JSON.stringify(events).includes('OLD HISTORY'), false);
      assert.equal(Reflect.get(ready.session, 'assistantText').size, 0);
      assert.equal(Reflect.get(ready.session, 'transcriptState').messages.size, 0);
      assert.equal(Reflect.get(ready.session, 'toolLabels').size, 0);
      assert.equal(Reflect.get(ready.session, 'currentModeId'), 'plan');
      assert.equal(Reflect.get(ready.session, 'replayingHistory'), false);
      assert.ok(ready.commands.some((command) => command.id === 'review:help'));
      await adapter.send(ready.session, 'Hello', { execTurnId: 'live-turn' });
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(JSON.stringify(events).includes('LIVE REPLY'));
      assert.equal(JSON.stringify(events).includes('OLD HISTORY'), false);
    } finally { await adapter.close(ready.session); }
  });
}
