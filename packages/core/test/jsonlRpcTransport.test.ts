import assert from 'node:assert/strict';
import test from 'node:test';

import {
  JsonlRpcClient,
  JsonlRpcError,
  JsonlRpcTransportError,
} from '../src/harness-host/transport/jsonlRpc.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';

class FakeChannel implements JsonRpcChannel {
  readonly written: string[] = [];
  readonly logs: string[] = [];
  private lineHandler: ((line: string) => void | Promise<void>) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;

  write(line: string): void {
    this.written.push(line);
  }
  onLine(handler: (line: string) => void | Promise<void>): void {
    this.lineHandler = handler;
  }
  onExit(handler: (reason: string) => void): void {
    this.exitHandler = handler;
  }
  log(message: string): void {
    this.logs.push(message);
  }
  async emit(frame: unknown): Promise<void> {
    await this.lineHandler?.(typeof frame === 'string' ? frame : JSON.stringify(frame));
  }
  exit(reason = 'the agent process exited'): void {
    this.exitHandler?.(reason);
  }
}

test('Pi commands use strict newline-terminated JSONL with correlation ids', async () => {
  const channel = new FakeChannel();
  const client = new JsonlRpcClient({ channel });
  const pending = client.request({ type: 'get_state' });

  assert.equal(channel.written.length, 1);
  assert.ok(channel.written[0].endsWith('\n'));
  assert.deepEqual(JSON.parse(channel.written[0]), { type: 'get_state', id: '1' });
  channel.emit({
    type: 'response',
    id: '1',
    command: 'get_state',
    success: true,
    data: { sessionId: 's1' },
  });
  assert.deepEqual(await pending, { sessionId: 's1' });
});

test('Pi failures and lost child processes are distinguished', async () => {
  const channel = new FakeChannel();
  const client = new JsonlRpcClient({ channel });
  const rejected = client.request({ type: 'prompt', message: 'x' });
  channel.emit({
    type: 'response',
    id: '1',
    command: 'prompt',
    success: false,
    error: 'provider unavailable',
  });
  await assert.rejects(
    rejected,
    (error: unknown) => error instanceof JsonlRpcError && error.message === 'provider unavailable',
  );

  const closed = client.request({ type: 'get_state' });
  channel.exit();
  await assert.rejects(
    closed,
    (error: unknown) => error instanceof JsonlRpcTransportError && error.kind === 'closed',
  );
});

test('an event is not mistaken for a response and a late reply is discarded', async () => {
  const channel = new FakeChannel();
  const events: string[] = [];
  const client = new JsonlRpcClient({
    channel,
    onEvent: (event) => { events.push(String(event.type)); },
  });
  const pending = client.request({ type: 'get_commands' });
  channel.emit({ type: 'agent_start' });
  channel.emit({ type: 'response', id: '1', command: 'get_commands', success: true, data: {} });
  await pending;
  channel.emit({ type: 'response', id: '1', command: 'get_commands', success: true, data: {} });

  assert.deepEqual(events, ['agent_start']);
  // The untrusted id is deliberately not written to the log.
  assert.ok(channel.logs.some((line) => line.includes('unknown request')));
});

test('an event handler failure propagates so the Pi session can be stopped', async () => {
  const channel = new FakeChannel();
  new JsonlRpcClient({
    channel,
    onEvent: async () => {
      throw new Error('durable event failed');
    },
  });

  await assert.rejects(
    channel.emit({ type: 'message_update' }),
    /durable event failed/,
  );
});
