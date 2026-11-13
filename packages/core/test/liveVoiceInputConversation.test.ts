/** LiveVoiceInput conversation (feature: exec-live): requests handed to the desktop, results spoken back, the voice playing and being cut off. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlFrames, emitToolRun, heard, pcm, setup, startTask, tick } from './support/liveHarness.js';

/** The real delegate answers before worker commentary can claim its voice. */
async function finishAcknowledgement(socket: ReturnType<typeof setup>['board']['sockets'][number]): Promise<void> {
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  await tick(650); // Finish both the audible hold and the configured quiet boundary.
}

test('a request becomes work for the desktop, and its result is spoken to that request', async () => {
  const { input, board, requests } = setup();
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(10);
  const socket = board.sockets[0]!;
  startTask(socket, 'item_1', 'how many files');
  await tick(40);

  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.id, 'item_1');
  assert.equal(requests[0]!.request, 'how many files');

  await finishAcknowledgement(socket);
  input.update('item_1', 'progress', 'Reading the folder.');
  input.update('item_1', 'done', 'There are **12** files. See `src/index.ts`.');
  await tick(20);
  // The function was answered first, then the delegate was told to continue, then the news came.
  const frames = controlFrames(socket).filter(frame => !String(frame.type).startsWith('session.input_audio.')).slice(1);
  assert.deepEqual(frames.slice(0, 2).map((f) => f.type), ['response.item.create', 'response.create']);
  const answer = frames[0]!.item as { type: string; call_id: string; output: string };
  assert.deepEqual([answer.type, answer.call_id, JSON.parse(answer.output).status], ['function_call_output', 'item_1', 'started']);
  // The service refuses an append addressed to a function-calling delegation, so these are about the call.
  assert.deepEqual(frames.slice(2).map((f) => [f.type, f.delegation_id, f.content]), [
    ['session.thinking.append', null, 'Reading the folder.'],
    ['session.commentary.append', null, 'Update on the work you started: There are 12 files. See src/index.ts.'],
  ]);
  await input.stop();
});

test('a failure from the desktop is spoken plainly', async () => {
  const { input, board } = setup();
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(10);
  const socket = board.sockets[0]!;
  startTask(socket, 'd', 'run tests');
  await tick(40);
  await finishAcknowledgement(socket);
  input.update('d', 'failed', 'The agent needs attention in its conversation.');
  await tick(20);
  const said = controlFrames(socket).find((f) => f.type === 'session.commentary.append');
  assert.match(said!.content as string, /The agent needs attention/);
  await input.stop();
});

test('a report for a task that is not running is ignored', async () => {
  const { input, board } = setup();
  input.micOpened();
  await tick(30);
  input.update('ghost', 'done', 'hello');
  await tick(10);
  assert.deepEqual(controlFrames(board.sockets[0]!).slice(1), []);
  await input.stop();
});

test('the voice is played, and speaking is reported only for real speech', async () => {
  const { input, engine, board, events } = setup();
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(5);
  const socket = board.sockets[0]!;
  const out = (level: number) => socket.emit({
    type: 'session.output_audio.delta', delta: pcm(level).toString('base64'),
  });
  out(0);
  assert.equal(events.includes('speaking'), false, 'silence in the stream is not speech');
  out(9000);
  assert.deepEqual(events.filter((e) => e === 'speaking' || e === 'quiet'), ['speaking']);
  assert.equal(engine.played.length, 2, 'everything is played, so the stream stays gapless');
  await tick(700);
  assert.deepEqual(events.filter((e) => e === 'speaking' || e === 'quiet'), ['speaking', 'quiet']);
  await input.stop();
});

test('recognized speech over the voice cuts it off and drops what was already in flight', async () => {
  const { input, engine, board, events } = setup({ floorGraceMs: 40 });
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  const out = () => socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  out();
  engine.speechStart();
  socket.emit(heard(' Stop', 0));
  assert.equal(engine.flushes, 1);
  assert.equal(events.includes('quiet'), true);
  const playedBefore = engine.played.length;
  out();
  assert.equal(engine.played.length, playedBefore, 'old reply audio still in flight is not played');

  // Still talking, the stream keeps going: the old reply must not come back in fragments.
  await tick(120);
  out();
  assert.equal(engine.played.length, playedBefore, 'nothing plays for as long as the person is speaking');

  // They finish: once the old reply's tail has gone by, the new answer is heard.
  engine.speechEnd();
  out();
  assert.equal(engine.played.length, playedBefore, 'the tail of the old reply is still dropped just after');
  await tick(60);
  out();
  assert.equal(engine.played.length, playedBefore + 1, 'the answer to what they said is played');
  await input.stop();
});

test('pressing the key cuts the voice off at once, without waiting to hear speech', async () => {
  const { input, engine, board } = setup({ floorGraceMs: 40 });
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(5);
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  assert.equal(engine.played.length, 1);
  input.micOpened();
  assert.equal(engine.flushes, 1, 'the voice stops the moment the key goes down');
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  assert.equal(engine.played.length, 1, 'and stays quiet while the key is held');
  await input.stop();
});

test('hands-free keeps listening, so only real speech takes the floor', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  assert.equal(engine.played.length, 1, 'an open microphone alone does not silence the voice');
  assert.equal(engine.flushes, 0);
  await input.stop();
});

test('speech while the voice is silent does not flush anything', async () => {
  const { input, engine } = setup();
  input.micOpened();
  await tick(30);
  engine.speechStart();
  assert.equal(engine.flushes, 0);
  await input.stop();
});

test('a request the desktop never answers fails on a deadline and is spoken', async () => {
  const { input, board } = setup({ taskTimeoutMs: 60 });
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(10);
  const socket = board.sockets[0]!;
  startTask(socket, 'd', 'slow thing');
  await tick(40);
  await finishAcknowledgement(socket);
  const said = controlFrames(socket).find((f) => f.type === 'session.commentary.append');
  assert.match(said!.content as string, /took too long/);
  await input.stop();
});

test('how a call went is logged as numbers only, never as words', async () => {
  const lines: string[] = [];
  const { input, engine, board } = setup({ onDiagnostic: (line) => lines.push(line) });
  input.micOpened();
  await tick(30);
  for (let i = 0; i < 10; i += 1) engine.mic(pcm(8000));
  board.sockets[0]!.emit(heard('my private words', 0));
  await input.stop();
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^audio accepted \d+s, loudest [1-9]\d+$/);
  assert.doesNotMatch(lines[0]!, /private/);
});

test('ending the call hangs up at once, and the next time the person talks a new call starts', async () => {
  const { input, board, events } = setup();
  input.micOpened();
  await tick(30);
  assert.equal(board.sockets.length, 1);
  await input.endCall();
  assert.equal(events.filter((e) => e.startsWith('ended:')).length, 1);
  assert.match(events.find((e) => e.startsWith('ended:'))!, /^ended:stopped:/);

  input.micClosed();
  input.micOpened();
  await tick(30);
  assert.equal(board.sockets.length, 2, 'a fresh call, not a revival of the old one');
  await input.stop();
});

test('ending a call that is not up does nothing', async () => {
  const { input, events } = setup();
  await input.endCall();
  assert.deepEqual(events.filter((e) => e.startsWith('ended:')), []);
  await input.stop();
});

test('a function the desktop owns goes to the desktop, and its answer goes back to the model', async () => {
  const asked: Array<{ callId: string; name: string; args: Record<string, unknown> }> = [];
  const { input, board } = setup({ onToolCall: (call) => asked.push(call) });
  input.micOpened();
  await tick(30);
  const socket = board.sockets[0]!;
  emitToolRun(socket, [{ callId: 'call_1', name: 'switch_project', args: { project: 'exec' } }]);
  await tick(20);
  assert.deepEqual(asked, [{ callId: 'call_1', name: 'switch_project', args: { project: 'exec' } }]);
  assert.deepEqual(controlFrames(socket).slice(1), [], 'the model waits for the answer');

  input.toolResult('call_1', { ok: true, project: 'exec' });
  await tick(20);
  const frames = controlFrames(socket).slice(1);
  assert.deepEqual(frames.map((f) => f.type), ['response.item.create', 'response.create']);
  assert.equal((frames[0]!.item as { output: string }).output, '{"ok":true,"project":"exec"}');
  await input.stop();
});

test('a desktop that never answers is reported failed to the model, not waited for', async () => {
  const { input, board } = setup({ onToolCall: () => undefined, toolTimeoutMs: 40 });
  input.micOpened();
  await tick(30);
  emitToolRun(board.sockets[0]!, [{ callId: 'call_1', name: 'list_options', args: {} }]);
  await tick(120);
  const answer = controlFrames(board.sockets[0]!).find((f) => f.type === 'response.item.create');
  assert.match((answer!.item as { output: string }).output, /too long/);
  await input.stop();
});

test('an unknown function is refused to the model', async () => {
  const { input, board } = setup({ onToolCall: () => assert.fail('never reaches the desktop') });
  input.micOpened();
  await tick(30);
  emitToolRun(board.sockets[0]!, [{ callId: 'call_1', name: 'delete_everything', args: {} }]);
  await tick(30);
  const answer = controlFrames(board.sockets[0]!).find((f) => f.type === 'response.item.create');
  assert.match((answer!.item as { output: string }).output, /no such function/);
  await input.stop();
});

test('lesson steps reach the desktop one by one as the model writes them', async () => {
  const steps: Array<[number, string | null]> = [];
  const { input, board } = setup({ onToolCall: () => undefined, onLessonStep: (_id, index, title) => steps.push([index, title]) });
  input.micOpened();
  await tick(30);
  const lesson = { title: 'Loops', steps: [
    { id: 'a', say: 'One.', anchor: { type: 'board' }, ops: [] },
    { id: 'b', say: 'Two.', anchor: { type: 'board' }, ops: [] },
  ] };
  emitToolRun(board.sockets[0]!, [{ callId: 'call_1', name: 'explain', args: lesson }]);
  await tick(20);
  assert.deepEqual(steps, [[0, 'Loops'], [1, 'Loops']]);
  await input.stop();
});

test('a result that arrives while the person is talking is held, and told once they finish', async () => {
  const { input, board } = setup();
  input.micOpened();
  await tick(30);
  const socket = board.sockets[0]!;
  startTask(socket, 'd', 'count files');
  await tick(40);
  // The key is still held: the service would speak it, and the person would never hear it.
  input.update('d', 'progress', 'Looking.');
  input.update('d', 'done', 'There are twelve files.');
  await tick(20);
  assert.deepEqual(controlFrames(socket).filter((f) => String(f.type).endsWith('.append')), []);

  input.micClosed();
  await tick(20);
  assert.deepEqual(controlFrames(socket).filter((f) => String(f.type).endsWith('.append')), [], 'the delegate still owns its pending acknowledgement');
  await finishAcknowledgement(socket);
  assert.deepEqual(
    controlFrames(socket).filter((f) => String(f.type).endsWith('.append')).map((f) => [f.type, f.content]),
    [['session.commentary.append', 'Update on the work you started: There are twelve files.']],
    'the result is told, once; progress that went stale is not',
  );
  await input.stop();
});

test('results held while the person talks are not told after the call ends', async () => {
  const { input, board } = setup();
  input.micOpened();
  await tick(30);
  const socket = board.sockets[0]!;
  startTask(socket, 'd', 'count files');
  await tick(40);
  input.update('d', 'done', 'There are twelve files.');
  await input.endCall();
  input.micClosed();
  await tick(20);
  assert.deepEqual(controlFrames(socket).filter((f) => String(f.type).endsWith('.append')), []);
});
