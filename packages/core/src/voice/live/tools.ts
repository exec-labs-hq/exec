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
export const CREATE_LOOP = 'create_loop';
export const OPEN = 'open';
export const STOP_TASK = 'stop_task';

/** The Exec screens `open` can show. The desktop maps each to its own route. */
export const OPEN_SCREENS = [
  'home', 'loops', 'plans', 'memory', 'library', 'settings', 'agent_settings', 'voice_settings',
  'permissions', 'notification_settings', 'usage', 'latest_task',
] as const;

/** Everything `explain` may draw. Mirrors the native validator, which is the authority. */
const EXPLAIN_DESCRIPTION = [
  'Teach something by voice while drawing it, like a patient tutor at a whiteboard. Use it only when the person explicitly asks',
  'to be taught on the board, for a concept that needs no view of their screen, such as how a loop works. It draws on Exec\'s board and cannot see their screen, windows, images, or UI;',
  'for anything about those, use start_task instead. Write the whole lesson in this one call: 4 to 6 steps, each one short spoken sentence in `say`',
  'plus the marks drawn while it is spoken. Write `say` the way a warm, patient tutor talks: plain words and contractions, one idea per step',
  'that builds on the last, an everyday analogy when it helps, and never a description of the drawing or its coordinates.',
  'Coordinates are 0 to 1 across the anchor, y grows downward. Anchor {"type":"board"} draws on Exec\'s board.',
  'Each op is {"op": NAME, ...fields}. Points are [x, y]; boxes are [x, y, width, height]. Examples:',
  '{"op":"text","at":[0.5,0.14],"text":"for i in 1...3 {"}, {"op":"ellipse","rect":[0.1,0.5,0.12,0.2]},',
  '{"op":"arrow","from":[0.24,0.6],"to":[0.4,0.6]}, {"op":"label","at":[0.1,0.78],"text":"prints 1"},',
  '{"op":"underline","from":[0.08,0.2],"to":[0.4,0.2]}, {"op":"highlight","rect":[0.06,0.1,0.4,0.1]}.',
  'At most 24 ops per step. Put code or short phrases in `text` ops and short names in `label` ops, spread over the board',
  'so nothing overlaps: give each idea its own area, keep every text and label clear of lines, boxes and arrows, and run an arrow',
  'from the edge of one shape to the edge of the next, never through words. A text or label is centered on its `at` point, so keep `at` x between 0.2 and 0.8 for anything longer than a word,',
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
      'Do not use it to ask how work already handed over is going (that is task_status), to create a Loop (that is create_loop),',
      'to stop that work (that is stop_task), or to show one of Exec\'s own screens (that is open).',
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
    description: [
      'Choose which coding agent, which of its models, and how much reasoning effort does the work. Pass only what the person named.',
      'Use it for "use Codex", "switch to Opus", "set effort to high", "max effort", or "Sonnet on low".',
      'Naming only an effort or only a model keeps the current agent. Effort levels depend on the model, and a level it lacks is answered with the ones it has.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: 'The agent name as the person said it, for example "Claude Code" or "Codex". Omit to keep the current agent.' },
        model: { type: 'string', description: 'The model name, if the person named one. Omit to keep the current model.' },
        effort: { type: 'string', description: 'The effort level as said, for example "low", "medium", "high", "extra high" or "max". Omit to leave it unchanged.' },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: LIST_OPTIONS,
    description: 'List the projects, the ready agents with their models, and where work currently goes. Call it when unsure what a name refers to.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: CREATE_LOOP,
    description: [
      'Create a Loop in a project so a coding agent pursues a goal on a recurring schedule or on demand until achieved.',
      'Call this whenever the person asks to create, set up, or schedule a Loop.',
      'Use the project and coding agent already chosen on this call unless the person names another.',
      'Convert spoken times to 24-hour HH:MM strings at least 15 minutes apart, and spoken days to three-letter weekday codes.',
      'Always pass scheduled: true with times (and weekdays when spoken) for a recurring schedule, and scheduled: false for an on-demand Loop.',
      'A time of day mentioned inside the goal, such as "this morning" or "10:30", is part of the goal and does not make the Loop recurring.',
      'If the person wants a schedule but gave no time of day, ask what time before calling.',
      'Set run_now to true only when the person explicitly asks to start the first Run right away.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'What the Loop must achieve, in the person\'s own words.' },
        name: { type: 'string', description: 'Short Loop title (two to six words). Optional.' },
        project: { type: 'string', description: 'Project name if the person named one.' },
        scheduled: { type: 'boolean', description: 'True for a recurring schedule, false for a manual on-demand Loop.' },
        times: {
          type: 'array',
          items: { type: 'string' },
          description: '24-hour HH:MM times at least 15 minutes apart, for example ["09:00", "17:00"].',
        },
        weekdays: {
          type: 'array',
          items: { type: 'string', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] },
          description: 'Days of the week when the Loop runs. Leave out for every day.',
        },
        timezone: { type: 'string', description: 'IANA timezone such as "UTC" or "America/New_York" if spoken.' },
        time_limit_minutes: { type: 'number', description: 'Per-Run time limit in minutes (1 to 480) if spoken.' },
        agent: { type: 'string', description: 'Coding agent name if spoken, for example "Claude Code" or "Codex".' },
        model: { type: 'string', description: 'Model name for that agent if spoken.' },
        run_now: { type: 'boolean', description: 'True only if the person asked to start the Loop immediately.' },
      },
      required: ['goal'],
      additionalProperties: false,
    },
  },
  {
    name: OPEN,
    description: [
      'Bring the Exec window forward and show one of its own screens, a project, or the task the latest request on this call went to,',
      'when the person asks to see, open, show, or go to it, such as "show me my Loops", "open voice settings", "open the vox project",',
      'or "show me that task". It changes only what Exec shows, never where work goes (that is switch_project).',
      'Pass screen or project, not both. Anything else they want to see, such as a file, a diff, or a web page, goes to start_task.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        screen: { type: 'string', enum: [...OPEN_SCREENS], description: 'An Exec screen. latest_task is the task the latest request on this call went to.' },
        project: { type: 'string', description: 'A project name as the person said it.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: STOP_TASK,
    description: [
      'Stop the work that the latest request on this call started and that is still running, when the person clearly asks to stop,',
      'cancel, or abort that work or the agent, such as "stop that task" or "cancel it, I changed my mind".',
      'A bare "stop", "wait", or "enough" said while the voice is talking means stop talking, never this.',
      'It stops only work asked for on this call. Say what it reports in one short sentence.',
    ].join(' '),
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
      },
      required: ['title', 'steps'],
      additionalProperties: false,
    },
  },
];

/** The tools the desktop answers itself: the Console for most, the app's own record for task_status. The rest are handled inside the voice host. */
export const CONSOLE_TOOLS: ReadonlySet<string> = new Set([SWITCH_PROJECT, CHOOSE_AGENT, LIST_OPTIONS, TASK_STATUS, EXPLAIN, CREATE_LOOP, OPEN, STOP_TASK]);
