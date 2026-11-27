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
import { CHOOSE_AGENT, CONSOLE_TOOLS, CREATE_LOOP, LIVE_TOOLS, START_TASK, STEER_TASK, TASK_STATUS } from '../src/voice/live/tools.js';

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
  assert.ok(names.includes(START_TASK));
  assert.equal(CONSOLE_TOOLS.has(START_TASK), false);
  for (const name of CONSOLE_TOOLS) assert.ok(names.includes(name), `${name} is offered to the model`);
  for (const name of names) assert.ok(name === START_TASK || CONSOLE_TOOLS.has(name), `${name} has a handler`);
});

test('the voice has no tool of its own for teaching: a lesson is handed to the coding agent like any other request', () => {
  assert.ok(!LIVE_TOOLS.some((tool) => tool.name === 'explain'));
  assert.match(LIVE_INSTRUCTIONS, /how something works/);
});

test('start_task passes the person\'s words on without asking for a lesson or more depth than they asked for', () => {
  const start = LIVE_TOOLS.find((tool) => tool.name === 'start_task')!;
  assert.match(start.description, /never add a request for a lesson, a longer answer, or more depth than they asked for/);
});

test('the voice is not scripted to say an acknowledgement, because it then says it without handing the work over', () => {
  // Measured on the real service: with 'say "On it." and stop' in the instructions, 4 of 12 teaching
  // requests were answered with "On it." and no hand-over at all; without it, 0 of 12.
  assert.doesNotMatch(LIVE_INSTRUCTIONS, /acknowledg|"On it\.?"/i);
});

test('on-screen requests go to the coding agent through start_task', () => {
  const start = LIVE_TOOLS.find((tool) => tool.name === START_TASK)!;
  // The hand-over tool and the voice instructions both claim what is on screen, and pass the request through.
  assert.match(start.description, /screen/i);
  assert.match(LIVE_INSTRUCTIONS, /screen/i);
  assert.doesNotMatch(LIVE_INSTRUCTIONS, /When asked to explain, show, or teach something, hand it over to be taught on the board\./);
});

test('current and project questions go to the coding agent, while sure general knowledge stays with the voice', () => {
  // Stale memory must never answer "the latest model", and a trivia question must never wait on a worker.
  assert.doesNotMatch(LIVE_INSTRUCTIONS, /Small talk and simple general questions you may answer directly/i);
  assert.match(LIVE_INSTRUCTIONS, /every question that needs their computer or current information/i);
  assert.match(LIVE_INSTRUCTIONS, /General knowledge is yours too/);
  const start = LIVE_TOOLS.find((tool) => tool.name === START_TASK)!;
  assert.match(start.description, /questions that need current information/i);
  assert.match(start.description, /general knowledge you are sure of, which you answer yourself/i);
  assert.doesNotMatch(start.description, /facts, current information, and how things work/i);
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

test('an idea added to running work goes to steer_task, never to a second task', () => {
  // Fail-before-fix: with only start_task, "focus on login instead" said mid-task started a competing task,
  // which the busy conversation refused, so the idea was lost and the person was told to say it again.
  const steer = LIVE_TOOLS.find((tool) => tool.name === STEER_TASK)!;
  assert.ok(steer, 'steer_task is offered');
  assert.equal(CONSOLE_TOOLS.has(STEER_TASK), true, 'the desktop answers it');
  assert.deepEqual(steer.parameters.required, ['idea']);
  assert.match(steer.description, /still running|in progress/i);
  const start = LIVE_TOOLS.find((tool) => tool.name === START_TASK)!;
  assert.match(start.description, /steer_task/);
  assert.match(LIVE_INSTRUCTIONS, /steer_task/);
  assert.match(LIVE_INSTRUCTIONS, /Never start a new task for it/);
  assert.doesNotMatch(LIVE_INSTRUCTIONS, /nothing is running or the agent cannot take it[^.]*new request/i);
  assert.match(LIVE_INSTRUCTIONS, /nothing is running[^.;]*offer to start it as a new request/i);
  assert.match(LIVE_INSTRUCTIONS, /cannot take[^.;]*wait until it finishes or stop it first/i);
  assert.match(LIVE_INSTRUCTIONS, /passed along, never that anything has changed/i);
  assert.match(steer.description, /nothing is running[^.;]*offer to start it as a new request/i);
  assert.match(steer.description, /cannot take[^.;]*wait until it finishes or stop it first/i);
  assert.match(steer.description, /passed along, never that anything has changed/i);
});

test('a progress note is spoken as what is being done, never as a finish', () => {
  assert.match(LIVE_INSTRUCTIONS, /progress note/i);
  assert.match(LIVE_INSTRUCTIONS, /never say the work is finished until a result says so/i);
});
