/** Checks the default session's sent policy, not the model's generated speech. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveSession } from '../src/voice/live/createLiveSession.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';

interface StartFrame {
  type: string;
  session: {
    model: string;
    instructions: string;
    delegation: { type: string; responses: { tools: Array<{ name: string; description?: string }> } };
  };
}

async function sentStartFrame(instructions?: string, voice = 'Puck'): Promise<StartFrame> {
  const socket = new FakeRealtimeSocket();
  let socketCreated!: () => void;
  const created = new Promise<void>(resolve => { socketCreated = resolve; });
  const session = createLiveSession({
    substrate: { onFrame: () => () => undefined, onSpeechStart: () => () => undefined, play: () => undefined, flush: () => undefined },
    url: 'wss://voice.test/live', voice, authorization: async () => 'test-only-token',
    socketFactory: () => { socketCreated(); return socket; },
    newId: () => 'test-call', onSessionStarted: () => undefined, onSessionEnded: () => undefined,
    onRequest: () => undefined, onSpeaking: () => undefined, onUnavailable: () => undefined,
    ...(instructions === undefined ? {} : { instructions }),
  });
  const connecting = session.connect({});
  try {
    await created;
    socket.open();
    socket.emit({ type: 'session.started', session: { id: 'test-session' } });
    await connecting;
    assert.equal(socket.sent.length, 1, 'the captured policy comes from the real session.start frame');
    const frame = JSON.parse(socket.sent[0]!) as StartFrame;
    assert.equal(frame.type, 'session.start');
    return frame;
  } finally {
    socket.close();
    await session.close();
  }
}

test('the default session sends one named voice with natural results and truthful delegation', async () => {
  const { session: { instructions } } = await sentStartFrame();
  assert.match(instructions, /You are Exec,/);
  assert.doesNotMatch(instructions, /\bhelper\b/i, 'the default must not introduce a second speaking persona');
  assert.match(instructions, /in your own voice without narrating internal handoffs/i);
  assert.match(instructions, /without[^.]*attributing each answer to another speaker/i);
  assert.match(instructions, /truthful about who performed the work when specifically asked/i);
  assert.match(instructions, /needed to explain task status or a failure/i);
  assert.match(instructions, /Never imply you saw anything beyond the image they shared, or that you ran or changed anything/i);
});

test('the default wire policy preserves tools, exact requests, status, lessons and observed results', async () => {
  const { session: { instructions, delegation } } = await sentStartFrame();
  assert.equal(delegation.type, 'responses');
  const tools = delegation.responses.tools.map(tool => tool.name);
  for (const name of ['start_task', 'task_status']) assert.ok(tools.includes(name), name);
  assert.ok(!tools.includes('explain'), 'lessons are the coding agent\'s, not a tool of the voice');
  const listOptions = delegation.responses.tools.find(tool => tool.name === 'list_options');
  assert.match(listOptions?.description ?? '', /\bbots\b/i, 'list_options schema must advertise bots alongside projects');
  assert.match(instructions, /every request, and every question that needs their computer or current information/i);
  assert.match(instructions, /with their exact words/i);
  assert.match(instructions, /For requests that need their computer or current information beyond a shared image, get the answer from the coding agent and never guess/i);
  assert.match(instructions, /call task_status/i);
  assert.match(instructions, /Never start a new task for that/i);
  assert.match(instructions, /current information such as the latest version of something[^.]*and how something works in their own project/i, 'current and project-specific questions are handed over');
  assert.doesNotMatch(instructions, /teaches or explains anything with a lesson/i, 'the voice must not promise a lesson for every explanation');
  assert.match(instructions, /when they ask to be taught a topic step by step, it teaches it with a lesson/i);
  assert.match(instructions, /While a lesson plays, its lines reach you one at a time as commentary\. Say each line exactly as written/i);
  assert.match(instructions, /Say only what a result told you/i);
  assert.match(instructions, /If it failed or you do not know, say so plainly/i);
});

test('the default policy requires a corresponding tool result before claiming handoff or completion', async () => {
  const { session: { instructions } } = await sentStartFrame();
  assert.match(instructions, /Do not claim that work was handed over or completed until the corresponding tool result confirms it/i);
});

test('explicit instruction overrides, including an empty override, remain verbatim on the wire', async () => {
  for (const instructions of ['Use these explicit test instructions.', '']) {
    assert.equal((await sentStartFrame(instructions)).session.instructions, instructions);
  }
});

test('the default policy is friendly and energetic, and states what Exec can do without claiming more', async () => {
  const { session: { instructions } } = await sentStartFrame();
  assert.match(instructions, /friendly, upbeat/i);
  assert.match(instructions, /Do not speak until the person speaks/i, 'energy never means speaking first');
  for (const ability of [/switches the project or personal bot/i, /which of its models, and how much effort/i, /creates Loops/i, /lesson on their screen/i, /how earlier work is going/i]) {
    assert.match(instructions, ability);
  }
  assert.match(instructions, /Never claim an ability that is not in this list/i);
  assert.match(instructions, /You cannot see their screen or touch their files yourself/i);
});

test('a different voice keeps Exec identity and uses the Gemini live model', async () => {
  const frame = await sentStartFrame(undefined, 'Achird');
  assert.match(frame.session.instructions, /You are Exec,/);
  assert.equal(frame.session.model, 'gemini-3.8-live');
  assert.doesNotMatch(frame.session.instructions, /SpawnThinking/);
  assert.match(frame.session.instructions, /Call the appropriate function directly/);
});
