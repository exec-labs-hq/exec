/**
 * What the voice can do, as functions the delegate model may call.
 *
 * Why: GPT-Live has no tool list of its own (`session.tools` is refused). Function calling is the
 * `responses` delegation: the voice answers at once while a delegate model decides which of these
 * to call. This file is the one list of them. The names and shapes here are the contract between
 * the delegate and Exec, so they are small, plain, and each does one thing.
 * How it fits: `LiveSession` sends this list when the call starts; `ToolCalls` receives the calls.
 *
 * Plain English: the things you can ask Exec to do out loud.
 */

import type { LiveToolSpec } from './protocol.js';

export const START_TASK = 'start_task';
export const SWITCH_PROJECT = 'switch_project';
export const CHOOSE_AGENT = 'choose_agent';
export const LIST_OPTIONS = 'list_options';
export const EXPLAIN = 'explain';
export const TASK_STATUS = 'task_status';

/** Everything `explain` may draw. Mirrors the native validator, which is the authority. */
const EXPLAIN_DESCRIPTION = [
  'Teach something by voice while drawing it, like a patient tutor at a whiteboard. Use it only when the person explicitly asks',
  'to be taught on the board, for a concept that needs no view of their screen, such as how a loop works. It draws on Exec\'s board and cannot see their screen, windows, images, or UI;',
  'for anything about those, use start_task instead. Write the whole lesson in this one call: 4 to 6 steps, each one short spoken sentence in `say`',
  'plus the marks drawn while it is spoken. Say each step as you would to a friend, not as a document.',
  'Coordinates are 0 to 1 across the anchor, y grows downward. Anchor {"type":"board"} draws on Exec\'s board.',
  'Each op is {"op": NAME, ...fields}. Points are [x, y]; boxes are [x, y, width, height]. Examples:',
  '{"op":"text","at":[0.5,0.14],"text":"for i in 1...3 {"}, {"op":"ellipse","rect":[0.1,0.5,0.12,0.2]},',
  '{"op":"arrow","from":[0.24,0.6],"to":[0.4,0.6]}, {"op":"label","at":[0.1,0.78],"text":"prints 1"},',
  '{"op":"underline","from":[0.08,0.2],"to":[0.4,0.2]}, {"op":"highlight","rect":[0.06,0.1,0.4,0.1]}.',
  'At most 24 ops per step. Put code or short phrases in `text` ops and short names in `label` ops, spread over the board',
  'so nothing overlaps. A text or label is centered on its `at` point, so keep `at` x between 0.2 and 0.8 for anything longer than a word,',
  'or it runs off the board. Every other question goes to start_task, never answered from memory.',
].join(' ');

const POINT = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 };
const OP_NAMES = [
  'line', 'arrow', 'trace', 'polyline', 'polygon', 'rect', 'ellipse', 'path', 'text', 'label', 'pointer', 'highlight',
  'ring', 'erase', 'clear', 'square_on_segment', 'angle_arc', 'right_angle', 'brace', 'underline', 'dimension',
];

/** One mark. Flat on purpose: a model fills a flat shape reliably, and the native validator is the authority. */
const OP_SCHEMA = {
  type: 'object',
  properties: {
    op: { type: 'string', enum: OP_NAMES },
    at: { ...POINT, description: 'text, label, pointer' },
    from: { ...POINT, description: 'line, arrow, trace, underline, brace, dimension, macros' },
    to: { ...POINT },
    vertex: { ...POINT, description: 'angle_arc, right_angle' },
    rect: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[x, y, width, height] for rect, ellipse, highlight, ring' },
    points: { type: 'array', items: POINT, description: 'polyline, polygon, path' },
    text: { type: 'string', description: 'text, label, dimension. At most 40 characters for a label, 120 for text.' },
    label: { type: 'string' },
    side: { type: 'string', enum: ['left', 'right'] },
    target: { type: 'string', description: 'erase: the id of the mark to remove' },
    id: { type: 'string' },
    cue: { type: 'number', description: 'Where in the spoken sentence the mark starts, 0 to 1.' },
    durMs: { type: 'number', description: 'How long it takes to draw, 100 to 4000.' },
  },
  required: ['op'],
};

export const LIVE_TOOLS: readonly LiveToolSpec[] = [
  {
    name: START_TASK,
    description: [
      'Hand any request or question to the coding agent, which runs in the background: anything about the person\'s files, code,',
      'projects, commands, or checking and changing something, and also facts, current information, and how things work.',
      'Returns at once; the result is spoken to the person when it is ready.',
      'Also use it for anything about what is on their screen, a window, an image, or the UI, including explaining it or guiding them',
      'through an action there: the agent can look at the screen, you cannot.',
      'Pass the request in the person\'s own words with the needed detail. Never answer such questions from memory.',
      'Do not use it to ask how work already handed over is going: that is task_status.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: { request: { type: 'string', description: 'What the person wants done, in full.' } },
      required: ['request'],
      additionalProperties: false,
    },
  },
  {
    name: SWITCH_PROJECT,
    description: 'Send the work to a different project by name, or to Tasks (the default personal workspace) with the name "Tasks".',
    parameters: {
      type: 'object',
      properties: { project: { type: 'string', description: 'The project name as the person said it, or "Tasks".' } },
      required: ['project'],
      additionalProperties: false,
    },
  },
  {
    name: CHOOSE_AGENT,
    description: 'Choose which coding agent, and optionally which model, does the work in the current project.',
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'The agent name as the person said it, for example "Claude Code" or "Codex".' },
        model: { type: 'string', description: 'The model name, if the person named one.' },
      },
      required: ['agent'],
      additionalProperties: false,
    },
  },
  {
    name: LIST_OPTIONS,
    description: 'List the projects, the ready agents with their models, and where work currently goes. Call it when unsure what a name refers to.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: TASK_STATUS,
    description: [
      'Report on work already handed to the coding agent, including earlier work from before this call or before the app restarted: how it is going,',
      'what it has done so far, how long it has run or been quiet, whether it is finished, or whether it is waiting for the person.',
      'Call it whenever they ask about the status, progress, or history of a task, or what they were working on before.',
      'It reads the desktop\'s own record, so it answers at once and never disturbs the running agent. Say the key facts in one or two short sentences.',
      'If ok is false, say plainly that you cannot read the status right now and that the chat has the details. If several tasks match, name them and ask which one.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        about: { type: 'string', description: 'The words the person used for the task, such as a project name or what it does. Leave out to hear about all recent tasks.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: EXPLAIN,
    description: EXPLAIN_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A short lesson title of two to four words.' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Lowercase letters, digits and dashes, unique in the lesson.' },
              say: { type: 'string', description: 'What Exec says aloud for this step. One or two plain sentences.' },
              anchor: { type: 'object', description: '{"type":"board"}' },
              ops: { type: 'array', items: OP_SCHEMA },
              clear: { type: 'string', enum: ['step', 'end', 'keep'], description: 'When the marks leave. Default end.' },
            },
            required: ['id', 'say', 'anchor', 'ops'],
          },
        },
        follow_ups: {
          type: 'array',
          items: { type: 'string' },
          description: 'Up to two short questions the person may ask next, for example "What about a while loop?".',
        },
      },
      required: ['title', 'steps'],
      additionalProperties: false,
    },
  },
];

/** The tools the desktop answers itself: the Console for most, the app's own record for task_status. The rest are handled inside the voice host. */
export const CONSOLE_TOOLS: ReadonlySet<string> = new Set([SWITCH_PROJECT, CHOOSE_AGENT, LIST_OPTIONS, TASK_STATUS, EXPLAIN]);
