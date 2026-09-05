#!/usr/bin/env node

import { createInterface } from 'node:readline';

const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const lines = createInterface({ input: process.stdin });

for await (const line of lines) {
  const request = JSON.parse(line);
  const response = (data = {}) => write({
    type: 'response',
    id: request.id,
    command: request.type,
    success: true,
    data,
  });

  switch (request.type) {
    case 'get_state':
      response({
        model: { provider: 'anthropic', id: 'fixture-model' },
        isStreaming: false,
        sessionFile: '/tmp/exec-fake-pi/session.jsonl',
        sessionId: 'fake-pi-session',
      });
      break;
    case 'get_available_models':
      response({ models: [] });
      break;
    case 'get_commands':
      response({ commands: [] });
      break;
    // The cross-process duplicate-resume regression deliberately makes native
    // resume unavailable. A matching request must be satisfied by the live
    // Harness Host binding before this fixture is ever contacted.
    case 'switch_session':
      response({ cancelled: true });
      break;
    case 'prompt': {
      response();
      const toolMessage = {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Inspecting.' },
          { type: 'toolCall', id: 'tool-1', name: 'read', arguments: { path: 'package.json' } },
        ],
        timestamp: 1_786_646_001_000,
        stopReason: 'toolUse',
      };
      const finalMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'exec-core' }],
        timestamp: 1_786_646_002_000,
        stopReason: 'stop',
      };
      write({ type: 'agent_start' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      for (const event of [
        { type: 'turn_start' },
        { type: 'message_end', message: toolMessage },
        { type: 'tool_execution_start', toolCallId: 'tool-1', toolName: 'read', args: { path: 'package.json' } },
        { type: 'tool_execution_end', toolCallId: 'tool-1', toolName: 'read', isError: false, result: { name: 'exec-core' } },
        { type: 'turn_end', message: toolMessage, toolResults: [] },
        { type: 'turn_start' },
        { type: 'message_end', message: finalMessage },
        { type: 'turn_end', message: finalMessage, toolResults: [] },
        { type: 'agent_end', messages: [toolMessage, finalMessage], willRetry: false },
        { type: 'agent_settled' },
      ]) write(event);
      break;
    }
    default:
      response();
  }
}
