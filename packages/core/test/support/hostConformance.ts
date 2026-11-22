/**
 * Shared RealtimeHost conformance (feature 2026-07-27-realtime-voice-host).
 *
 * Every host implementation must pass this. It observes only through the seam
 * plus a small harness that knows how to simulate a model tool call and read
 * what the host emitted, so the same expectations hold for FakeHost and
 * GeminiRealtimeHost. Any future provider must satisfy these behaviours.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RealtimeHost, ToolTicket } from '../../src/voice/realtimeHost.js';

export interface HostHarness {
  /** Create and connect the host with the given tool handler. */
  connect(onToolCall: (name: string, args: unknown) => ToolTicket): Promise<RealtimeHost>;
  /** Simulate the model calling `start_task`; resolve when the host handled it. */
  emitStartTask(args: { title: string; instruction: string }): Promise<void>;
  /** How many distinct outbound "speak this" turns the host produced. */
  spokenTurns(): number;
  /** Did the host answer the tool call with a ticket (not the work result)? */
  answeredWithTicket(): boolean;
}

export function runHostConformance(name: string, makeHarness: () => HostHarness) {
  test(`${name}: a tool call is answered with a ticket, not the work result`, async () => {
    const harness = makeHarness();
    let seen: { name: string; args: any } | null = null;
    await harness.connect((n, a) => {
      seen = { name: n, args: a };
      return { callId: 'x', accepted: true, taskId: 'task-1' };
    });
    await harness.emitStartTask({ title: 'fix auth', instruction: 'fix the bridge' });
    assert.equal(seen!.name, 'start_task');
    assert.equal(seen!.args.title, 'fix auth');
    assert.ok(harness.answeredWithTicket(), 'the call was answered with a ticket');
  });

  test(`${name}: barge-in and inject are available through the seam`, async () => {
    const harness = makeHarness();
    const host = await harness.connect(() => ({ callId: 'x', accepted: true }));
    assert.doesNotThrow(() => host.cancelResponse());
    assert.doesNotThrow(() => host.inject({ text: 'done', floor: 'when_free' }));
    assert.doesNotThrow(() => host.sendAudio(Buffer.from([1, 2, 3])));
    await host.close();
    assert.equal(host.state, 'closed');
  });
}
