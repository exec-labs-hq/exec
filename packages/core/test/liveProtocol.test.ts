/**
 * GPT-Live protocol (feature: exec-live). Pure functions, no network.
 * Frame shapes below are copied from a real gpt-live-1 session, not from the documentation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DELEGATE_INSTRUCTIONS } from '../src/voice/live/delegateInstructions.js';
import {
  appendFrame,
  audioFrame,
  chunkForAppend,
  controlFrame,
  MAX_ACKNOWLEDGEMENT_DELAY_MS,
  parseLiveEvent,
  responseCreateFrame,
  startFrame,
  toolOutputFrame,
} from '../src/voice/live/protocol.js';

test('session.started yields the session id and nothing else', () => {
  const event = parseLiveEvent(JSON.stringify({
    type: 'session.started',
    client_event_id: 'start',
    session: { id: 'live_abc', model: 'gpt-live-1' },
  }));
  assert.deepEqual(event, { type: 'started', sessionId: 'live_abc' });
});

test('output audio decodes to PCM bytes and carries no timestamps', () => {
  const pcm = Buffer.from([1, 2, 3, 4]);
  const event = parseLiveEvent(JSON.stringify({ type: 'session.output_audio.delta', delta: pcm.toString('base64') }));
  assert.equal(event?.type, 'audio');
  assert.ok(event?.type === 'audio' && event.pcm.equals(pcm));
});

test('input and output transcript deltas keep the session clock', () => {
  const user = parseLiveEvent(JSON.stringify({
    type: 'session.input_transcript.delta', start_ms: 1000, end_ms: 1200, delta: ', can',
  }));
  assert.deepEqual(user, { type: 'transcript', role: 'user', text: ', can', startMs: 1000, endMs: 1200 });
  const assistant = parseLiveEvent(JSON.stringify({
    type: 'session.output_transcript.delta', start_ms: 6800, end_ms: 7000, delta: 'I',
  }));
  assert.deepEqual(assistant, { type: 'transcript', role: 'assistant', text: 'I', startMs: 6800, endMs: 7000 });
});

test('a delegation carries only an id and a time, never the words', () => {
  const event = parseLiveEvent(JSON.stringify({
    type: 'session.delegation.created',
    offset_ms: 4400,
    delegation: { id: 'item_1', type: 'delegation', target: 'client' },
  }));
  assert.deepEqual(event, { type: 'delegation', id: 'item_1', offsetMs: 4400, target: 'client' });
});

test('appended acknowledgements name their kind and the command they answer', () => {
  for (const kind of ['thinking', 'commentary', 'status', 'instructions'] as const) {
    const event = parseLiveEvent(JSON.stringify({ type: `session.${kind}.appended`, client_event_id: 'ack' }));
    assert.deepEqual(event, { type: 'appended', kind, clientEventId: 'ack' });
  }
});

test('usage is a cumulative snapshot and close reports its reason', () => {
  assert.deepEqual(parseLiveEvent('{"type":"session.usage.updated","usage":{"seconds":14}}'), { type: 'usage', seconds: 14 });
  assert.deepEqual(
    parseLiveEvent('{"type":"session.closed","reason":"close_requested","usage":{"seconds":15}}'),
    { type: 'closed', reason: 'close_requested', usageSeconds: 15 },
  );
  assert.deepEqual(
    parseLiveEvent('{"type":"session.closed","reason":"close_requested"}'),
    { type: 'closed', reason: 'close_requested', usageSeconds: null },
  );
});

test('an error names its code, message and the command it rejects', () => {
  const event = parseLiveEvent(JSON.stringify({
    type: 'error',
    error: { code: 'integer_above_max_value', message: 'too big', client_event_id: 'start' },
  }));
  assert.deepEqual(event, { type: 'error', code: 'integer_above_max_value', message: 'too big', clientEventId: 'start' });
  assert.deepEqual(parseLiveEvent('{"type":"error"}'), {
    type: 'error', code: 'unknown', message: 'The voice service reported an error.', clientEventId: null,
  });
});

test('unknown, malformed and hostile frames become nothing', () => {
  for (const raw of [
    'not json', '[]', 'null', '"x"', '{}', '{"type":"session.unheard_of"}',
    '{"type":"session.started"}',
    '{"type":"session.output_audio.delta","delta":7}',
    '{"type":"session.input_transcript.delta","delta":"x","start_ms":"1","end_ms":2}',
    '{"type":"session.input_transcript.delta","delta":"x","start_ms":-1,"end_ms":2}',
    '{"type":"session.delegation.created","offset_ms":1}',
    '{"type":"session.delegation.created","offset_ms":1,"delegation":{}}',
    '{"type":"session.thinking.appended"}',
    '{"type":"session.usage.updated","usage":{"seconds":"9"}}',
  ]) assert.equal(parseLiveEvent(raw), null, raw);
});

test('start asks for client delegation, 24 kHz PCM and the chosen voice', () => {
  const frame = JSON.parse(startFrame({
    model: 'gpt-live-1', instructions: 'be brief', voice: 'marin', acknowledgementDelayMs: 500,
  }));
  assert.equal(frame.type, 'session.start');
  assert.deepEqual(frame.session, {
    model: 'gpt-live-1',
    instructions: 'be brief',
    audio: { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: 'marin' } },
    delegation: { type: 'client', acknowledgement_delay_ms: 500 },
  });
});

test('no voice leaves the choice to the service', () => {
  const frame = JSON.parse(startFrame({ model: 'm', instructions: 'i', voice: null, acknowledgementDelayMs: 0 }));
  assert.equal('output' in frame.session.audio, false);
});

test('the acknowledgement delay is held inside what the service accepts', () => {
  const delay = (ms: number) => JSON.parse(startFrame({
    model: 'm', instructions: 'i', voice: null, acknowledgementDelayMs: ms,
  })).session.delegation.acknowledgement_delay_ms;
  assert.equal(delay(1500), MAX_ACKNOWLEDGEMENT_DELAY_MS);
  assert.equal(delay(-5), 0);
  assert.equal(delay(250.9), 250);
});

test('audio, control and append frames match the wire', () => {
  const pcm = Buffer.from([9, 8, 7]);
  assert.deepEqual(JSON.parse(audioFrame(pcm)), { type: 'session.input_audio.append', audio: pcm.toString('base64') });
  assert.deepEqual(JSON.parse(controlFrame('session.close')), { type: 'session.close' });
  assert.deepEqual(JSON.parse(appendFrame('commentary', 'e1', 'item_1', 'done')), {
    type: 'session.commentary.append', event_id: 'e1', delegation_id: 'item_1', content: 'done',
  });
  assert.equal(JSON.parse(appendFrame('instructions', 'e2', null, 'x')).delegation_id, null);
});

test('short text is one chunk and long text loses nothing', () => {
  assert.deepEqual(chunkForAppend('hello'), ['hello']);
  assert.deepEqual(chunkForAppend('   '), []);
  const sentence = 'The build finished and all forty tests passed. ';
  const long = sentence.repeat(60).trim();
  const chunks = chunkForAppend(long, 200);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 200, `${chunk.length}`);
  assert.equal(chunks.join(' ').replace(/\s+/g, ' '), long.replace(/\s+/g, ' '));
});

test('text with no break points is cut at the limit and never splits an emoji', () => {
  const wall = 'x'.repeat(50);
  assert.deepEqual(chunkForAppend(wall, 20).map((c) => c.length), [20, 20, 10]);
  const emoji = '😀'.repeat(15);
  const chunks = chunkForAppend(emoji, 7);
  assert.equal(chunks.join(''), emoji);
  for (const chunk of chunks) assert.doesNotMatch(chunk, /^[\udc00-\udfff]|[\ud800-\udbff]$/);
});

// Frames below are copied from a real gpt-live-1 session with `delegation.type: "responses"`.
const delegateFrame = (event: Record<string, unknown>) =>
  JSON.stringify({ type: 'response.event', delegation_id: 'item_D', event });

test('a function call from the delegate model is read from its stream: start, pieces, finish', () => {
  const item = { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'switch_project' };
  assert.deepEqual(
    parseLiveEvent(delegateFrame({ type: 'response.output_item.added', item: { ...item, status: 'in_progress', arguments: '' } })),
    { type: 'tool_started', delegationId: 'item_D', itemId: 'fc_1', callId: 'call_1', name: 'switch_project' },
  );
  assert.deepEqual(
    parseLiveEvent(delegateFrame({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"na' })),
    { type: 'tool_args', itemId: 'fc_1', delta: '{"na' },
  );
  assert.deepEqual(
    parseLiveEvent(delegateFrame({ type: 'response.output_item.done', item: { ...item, status: 'completed', arguments: '{"name":"Exec"}' } })),
    { type: 'tool_call', delegationId: 'item_D', itemId: 'fc_1', callId: 'call_1', name: 'switch_project', arguments: '{"name":"Exec"}' },
  );
});

test('the delegate model finishing is an event, and its reasoning and text are not', () => {
  assert.deepEqual(parseLiveEvent(delegateFrame({ type: 'response.completed', response: { status: 'completed' } })),
    { type: 'delegate_ended', delegationId: 'item_D', status: 'completed' });
  assert.deepEqual(parseLiveEvent(delegateFrame({ type: 'response.failed', response: {} })),
    { type: 'delegate_ended', delegationId: 'item_D', status: 'failed' });
  for (const event of [
    { type: 'response.output_item.added', item: { id: 'rs_1', type: 'reasoning' } },
    { type: 'response.output_text.delta', delta: 'Done' },
    { type: 'response.created' },
  ]) {
    assert.equal(parseLiveEvent(delegateFrame(event)), null);
  }
  assert.equal(parseLiveEvent(JSON.stringify({ type: 'response.event', event: { type: 'response.completed' } })), null, 'no delegation id');
});

test('with tools the call starts as a function-calling delegation, and the model is never chosen here', () => {
  const frame = JSON.parse(startFrame({
    model: 'gpt-live-1', instructions: 'x', voice: null, acknowledgementDelayMs: 800,
    tools: [{ name: 'switch_project', description: 'Switch.', parameters: { type: 'object', properties: {} } }],
  }));
  assert.deepEqual(frame.session.delegation, {
    type: 'responses',
    responses: {
      instructions: DELEGATE_INSTRUCTIONS,
      tools: [{ type: 'function', name: 'switch_project', description: 'Switch.', parameters: { type: 'object', properties: {} } }],
    },
  });
  assert.equal('tools' in frame.session, false, 'the service refuses session.tools');
});

test('a function answer and the continue are the two frames the service accepts for them', () => {
  assert.deepEqual(JSON.parse(toolOutputFrame('e1', 'call_1', '{"ok":true}')), {
    type: 'response.item.create', event_id: 'e1', item: { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' },
  });
  assert.deepEqual(JSON.parse(responseCreateFrame('e2')), { type: 'response.create', event_id: 'e2' });
});
