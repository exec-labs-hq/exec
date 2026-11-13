/**
 * The function list the voice model is given (feature: exec-live). The relay refuses a list that
 * breaks its limits, and a refused list means no call can start at all, so the limits are pinned
 * here, next to the list, where an edit would be seen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_VOICE } from '../src/voice/characters.js';
import { liveInstructions } from '../src/voice/live/instructions.js';

const LIVE_INSTRUCTIONS = liveInstructions(DEFAULT_VOICE);
import { CHOOSE_AGENT, CONSOLE_TOOLS, CREATE_LOOP, EXPLAIN, LIVE_TOOLS, START_TASK, TASK_STATUS } from '../src/voice/live/tools.js';

// Mirrors services/api/internal/voicelive/start.go.
const MAX_TOOLS = 12;
const MAX_DESCRIPTION = 4 << 10;
const MAX_SCHEMA = 16 << 10;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;

test('the list fits what the relay accepts, with room to grow', () => {
  assert.ok(LIVE_TOOLS.length <= MAX_TOOLS);
  for (const tool of LIVE_TOOLS) {
    assert.match(tool.name, NAME);
    assert.ok(tool.description.length <= MAX_DESCRIPTION / 2, `${tool.name} description`);
    assert.ok(JSON.stringify(tool.parameters).length <= MAX_SCHEMA / 2, `${tool.name} schema`);
  }
  assert.equal(new Set(LIVE_TOOLS.map((tool) => tool.name)).size, LIVE_TOOLS.length, 'names are unique');
});

test('every function is handled by exactly one side: the host runs start_task, the desktop the rest', () => {
  const names = LIVE_TOOLS.map((tool) => tool.name);
  assert.ok(names.includes(START_TASK) && names.includes(EXPLAIN));
  assert.equal(CONSOLE_TOOLS.has(START_TASK), false);
  for (const name of CONSOLE_TOOLS) assert.ok(names.includes(name), `${name} is offered to the model`);
  for (const name of names) assert.ok(name === START_TASK || CONSOLE_TOOLS.has(name), `${name} has a handler`);
});

test('the lesson tool tells the model that text is centered on its point, so it keeps long text off the edges', () => {
  const explain = LIVE_TOOLS.find((tool) => tool.name === EXPLAIN);
  assert.match(explain!.description, /centered on its `at` point/);
});

test('the lesson tool asks for spoken, tutor-like lines and arrows that never cross words', () => {
  const explain = LIVE_TOOLS.find((tool) => tool.name === EXPLAIN)!;
  assert.match(explain.description, /warm, patient tutor/);
  assert.match(explain.description, /never through words/);
});

test('the voice is not scripted to say an acknowledgement, because it then says it without handing the work over', () => {
  // Measured on the real service: with 'say "On it." and stop' in the instructions, 4 of 12 "explain"
  // requests were answered with "On it." and no hand-over at all; without it, 0 of 12.
  assert.doesNotMatch(LIVE_INSTRUCTIONS, /acknowledg|"On it\.?"/i);
});

test('on-screen requests go to the coding agent through start_task, and only board lessons are drawn directly', () => {
  const start = LIVE_TOOLS.find((tool) => tool.name === START_TASK)!;
  const explain = LIVE_TOOLS.find((tool) => tool.name === EXPLAIN)!;
  // The direct lesson tool cannot see the screen, so it must say it is for the board only.
  assert.match(explain.description, /cannot see/i);
  assert.doesNotMatch(explain.description, /whenever the person asks you to explain/i);
  // The hand-over tool and the voice instructions both claim what is on screen, and pass the request through.
  assert.match(start.description, /screen/i);
  assert.match(LIVE_INSTRUCTIONS, /screen/i);
  assert.doesNotMatch(LIVE_INSTRUCTIONS, /When asked to explain, show, or teach something, hand it over to be taught on the board\./);
});

test('every question goes to the coding agent: the voice is never told it may answer from its own knowledge', () => {
  // Fail-before-fix: the instructions said "Small talk and simple general questions you may answer directly",
  // which let the voice model answer facts (such as the latest model) from stale memory.
  assert.doesNotMatch(LIVE_INSTRUCTIONS, /answer[^.]*directly/i);
  assert.match(LIVE_INSTRUCTIONS, /every request and every question/i);
  assert.match(LIVE_INSTRUCTIONS, /current information/i);
  const explain = LIVE_TOOLS.find((tool) => tool.name === EXPLAIN)!;
  const start = LIVE_TOOLS.find((tool) => tool.name === START_TASK)!;
  assert.doesNotMatch(explain.description, /plain facts you can just say/i);
  assert.match(explain.description, /explicitly asks/i);
  assert.match(start.description, /question/i);
});

test('"how is it going" is answered from the desktop\'s record of the task, never by starting another task', () => {
  // Fail-before-fix: with no status function, and instructions that handed over everything, a status
  // question was sent to the busy coding agent as a second prompt, which the agent refused.
  const status = LIVE_TOOLS.find((tool) => tool.name === TASK_STATUS)!;
  assert.ok(status, 'task_status is offered');
  assert.equal(CONSOLE_TOOLS.has(TASK_STATUS), true, 'the desktop answers it');
  assert.match(status.description, /how .*going|progress|status/i);
  assert.match(LIVE_INSTRUCTIONS, /task_status/);
  assert.match(LIVE_INSTRUCTIONS, /never start a new task for/i);
  const start = LIVE_TOOLS.find((tool) => tool.name === START_TASK)!;
  assert.match(start.description, /task_status/);
});

test('task_status also answers about earlier work, and can be narrowed to the task the person named', () => {
  // Fail-before-fix: it only described the current call, so after the bar was closed and reopened (or the app
  // restarted) the voice had no way to be asked about a task that was still running or had finished.
  const status = LIVE_TOOLS.find((tool) => tool.name === TASK_STATUS)!;
  const properties = (status.parameters as { properties: Record<string, { type: string }> }).properties;
  assert.equal(properties.about?.type, 'string', 'a named task narrows the answer');
  assert.match(status.description, /earlier|before|previous/i);
  assert.match(LIVE_INSTRUCTIONS, /earlier|before/i);
  assert.match(LIVE_INSTRUCTIONS, /several tasks|which one/i);
  assert.match(status.description, /ok.*false|unavailable/i, 'the model knows what to say when status cannot be read');
});

test('create_loop is offered for spoken Loop creation and kept separate from one-off start_task', () => {
  const create = LIVE_TOOLS.find((tool) => tool.name === CREATE_LOOP)!;
  assert.ok(create, 'create_loop is offered');
  assert.equal(CONSOLE_TOOLS.has(CREATE_LOOP), true, 'the desktop answers create_loop');
  assert.match(create.description, /schedule|recurring|Loop/i);
  const start = LIVE_TOOLS.find((tool) => tool.name === START_TASK)!;
  assert.match(start.description, /create_loop/);
  assert.match(LIVE_INSTRUCTIONS, /creating a Loop/i);
});

test('choose_agent takes an effort level, and every field is optional so "set effort to high" is one call', () => {
  const choose = LIVE_TOOLS.find((tool) => tool.name === CHOOSE_AGENT)!;
  const parameters = choose.parameters as { properties: Record<string, unknown>; required: string[] };
  assert.deepEqual(Object.keys(parameters.properties).sort(), ['agent', 'effort', 'model']);
  assert.deepEqual(parameters.required, []);
  assert.match(choose.description, /effort/i);
});
