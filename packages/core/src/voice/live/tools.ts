/**
 * What the voice can do, as native function declarations.
 *
 * The API converts this list to Gemini declarations. The normalized desktop envelopes also accept
 * legacy delegated calls; both paths use the same names, schemas, and bounded execution rules.
 * How it fits: `LiveSession` sends this list when the call starts; `ToolCalls` receives the calls.
 *
 * Plain English: the things you can ask Exec to do out loud.
 */

import type { LiveToolSpec } from './protocol.js';

export const START_TASK = 'start_task';
export const SWITCH_PROJECT = 'switch_project';
export const SWITCH_DESTINATION = 'switch_destination';
export const CHOOSE_AGENT = 'choose_agent';
export const LIST_OPTIONS = 'list_options';
export const TASK_STATUS = 'task_status';
export const CREATE_LOOP = 'create_loop';
export const OPEN = 'open';
export const STOP_TASK = 'stop_task';
export const STEER_TASK = 'steer_task';

/** The Exec screens `open` can show. The desktop maps each to its own route. */
export const OPEN_SCREENS = [
  'home', 'loops', 'plans', 'memory', 'library', 'settings', 'agent_settings', 'voice_settings',
  'permissions', 'notification_settings', 'usage', 'latest_task',
] as const;

export const LIVE_TOOLS: readonly LiveToolSpec[] = [
  {
    name: START_TASK,
    description: [
      'Hand a request to the coding agent, which runs in the background: anything about the person\'s files, code,',
      'projects, commands, or checking and changing something, and also questions that need current information, such as latest versions, news, or prices.',
      'Returns at once; the result is spoken to the person when it is ready.',
      'When the person included an image in this turn from Magic Pencil or Select Area and only asks what is in it or for an explanation of what they marked or selected, answer directly from that image without calling start_task.',
      'When the person asks to edit code or files, run commands, inspect project files beyond the image, guide them through an action in an app, or asks about what is on their screen without a current-turn image (including a later screen follow-up with no new image), call start_task so the coding agent can inspect and act.',
      'Pass the request in the person\'s own words with the needed detail, and never add a request for a lesson, a longer answer, or more depth than they asked for.',
      'Do not use it for conversation or general knowledge you are sure of, which you answer yourself; never answer project-specific or current-information questions from memory.',
      'Do not use it to ask how work already handed over is going (that is task_status), to create a Loop (that is create_loop),',
      'to stop that work (that is stop_task), to add an idea or correction to work that is still running (that is steer_task),',
      'or to show one of Exec\'s own screens (that is open).',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: { request: { type: 'string', description: 'What the person wants done, in full.' } },
      required: ['request'],
      additionalProperties: false,
    },
  },
  {
    name: SWITCH_DESTINATION,
    description: 'Choose where future spoken work goes: a personal bot or project by name. Viewing another chat does not change this choice. If names overlap, ask which kind and name.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The bot or project name as said.' },
        kind: { type: 'string', enum: ['bot', 'project'], description: 'Only supply the kind when the person named it or clarified an ambiguity.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: SWITCH_PROJECT,
    description: 'Compatibility function for choosing a project. Prefer switch_destination to choose a named bot or project.',
    parameters: {
      type: 'object',
      properties: { project: { type: 'string', description: 'The project name as the person said it.' } },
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
    description: 'List the bots, the projects, the ready agents with their models, and where work currently goes. Call it when unsure what a name refers to.',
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
      'or "show me that task". It changes only what Exec shows, never where work goes (that is switch_destination).',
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
    name: STEER_TASK,
    description: [
      'Pass the person\'s idea, correction, or extra detail to work already handed to the coding agent and still running,',
      'when they say it while that work is in progress, such as "focus on login instead", "also check the staging config", "try a mock", or "leave the tests alone".',
      'Pass their words in full. It redirects the running work: it never starts new work and never stops it.',
      'Use start_task for an unrelated new request, stop_task to stop, and task_status for how it is going.',
      'When delivered, say that the idea was passed along, never that anything has changed.',
      'If it reports that nothing is running, say so plainly in one sentence and offer to start it as a new request; if the running agent cannot take mid-turn input, say so plainly and offer to wait until it finishes or stop it first.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: { idea: { type: 'string', description: 'What the person wants changed or added, in their own words.' } },
      required: ['idea'],
      additionalProperties: false,
    },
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
];

/** The tools the desktop answers itself: the Console for most, the app's own record for task_status. The rest are handled inside the voice host. */
export const CONSOLE_TOOLS: ReadonlySet<string> = new Set([SWITCH_DESTINATION, SWITCH_PROJECT, CHOOSE_AGENT, LIST_OPTIONS, TASK_STATUS, CREATE_LOOP, OPEN, STOP_TASK, STEER_TASK]);
