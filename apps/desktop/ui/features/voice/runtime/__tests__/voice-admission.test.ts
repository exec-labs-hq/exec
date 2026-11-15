import { beforeEach, expect, test, vi } from 'vitest';
import { VOICE_BRIEF, withBrief } from '../../model/brief.js';
import { NO_AGENT_READY, noWorktreeSentence, type ReadyAgent } from '../../model/destination.js';
import {
  admitVoiceRequest,
  COULDNT_START,
  inOrder,
  NO_PROJECT_OPEN,
  ON_SCREEN,
  runAdmittedTurn,
  TASKS_LOADING,
  VoiceRefusal,
  type AdmissionContext,
} from '../voice-admission.js';

const turn = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../delegated-turn.js', () => ({ runDelegatedTurn: turn.run }));

interface Ready { binding: { sessionId: string } }
const codex: ReadyAgent = { harnessId: 'codex', name: 'Codex', models: ['gpt-5'] };
const pi: ReadyAgent = { harnessId: 'pi', name: 'Pi', models: [] };
const name = (id: string): string => ({ codex: 'Codex', pi: 'Pi', gone: 'Gone Agent' })[id] ?? id;

const ensureTask = vi.fn(async (): Promise<Ready> => ({ binding: { sessionId: 'task-1' } }));
const submitTask = vi.fn(async () => undefined);
const ensureProject = vi.fn(async (): Promise<Ready> => ({ binding: { sessionId: 'chat-1' } }));
const submitProject = vi.fn(async () => undefined);
const loadSaved = vi.fn(async () => null as { harnessId: string; modelId: string | null } | null);

const project = {
  repositoryId: 'r1',
  openChat: null as { conversationId: string | null; agent: { harnessId: string; modelId: string | null } | null } | null,
  pick: null as { harnessId: string; modelId: string | null } | null,
  loadSaved,
  ensure: ensureProject,
  submit: submitProject,
};
const context = (over: Partial<AdmissionContext<Ready>> = {}): AdmissionContext<Ready> => ({
  destination: { kind: 'tasks' },
  ready: [codex, pi],
  last: null,
  tasks: { scopeId: 'scope', openTask: null, homeAgent: null, ensure: ensureTask, submit: submitTask },
  project: null,
  other: null,
  ...over,
});
const projectContext = (over: Partial<typeof project> = {}): AdmissionContext<Ready> => context({
  destination: { kind: 'project', repositoryId: 'r1', repositoryName: 'vox' },
  project: { ...project, ...over },
});

beforeEach(() => {
  vi.clearAllMocks();
  project.openChat = null;
  project.pick = null;
  loadSaved.mockResolvedValue(null);
});

test('a new Task uses the agent Home would use, and the text is sent only after it is prepared', async () => {
  const admission = await admitVoiceRequest(context({
    tasks: { scopeId: 'scope', openTask: null, homeAgent: { harnessId: 'pi', modelId: null }, ensure: ensureTask, submit: submitTask },
  }), 'plan my week', name);
  expect(ensureTask).toHaveBeenCalledWith('scope', { conversationId: null, harnessId: 'pi', modelId: null }, false);
  expect(submitTask).not.toHaveBeenCalled();
  expect(admission.sessionId).toBe('task-1');
  await admission.submit();
  expect(submitTask).toHaveBeenCalledWith(withBrief('plan my week'), [], 'plan my week', { binding: { sessionId: 'task-1' } });
});

test('the Task on screen is continued rather than starting another', async () => {
  await admitVoiceRequest(context({
    tasks: {
      scopeId: 'scope', homeAgent: { harnessId: 'pi', modelId: null }, ensure: ensureTask, submit: submitTask,
      openTask: { conversationId: 'task-9', agent: { harnessId: 'codex', modelId: 'gpt-5' } },
    },
  }), 'and also this', name);
  expect(ensureTask).toHaveBeenCalledWith('scope', { conversationId: 'task-9', harnessId: 'codex', modelId: 'gpt-5' }, true);
});

test('a Task is not started before Tasks have loaded, and nothing is created', async () => {
  await expect(admitVoiceRequest(context({
    tasks: { scopeId: null, openTask: null, homeAgent: null, ensure: ensureTask, submit: submitTask },
  }), 'x', name)).rejects.toThrow(TASKS_LOADING);
  expect(ensureTask).not.toHaveBeenCalled();
});

test('a Home agent that is not ready is named, never replaced', async () => {
  const refused = admitVoiceRequest(context({
    tasks: { scopeId: 'scope', openTask: null, homeAgent: { harnessId: 'gone', modelId: null }, ensure: ensureTask, submit: submitTask },
  }), 'x', name);
  await expect(refused).rejects.toBeInstanceOf(VoiceRefusal);
  await expect(refused).rejects.toThrow("Gone Agent isn't ready");
  expect(ensureTask).not.toHaveBeenCalled();
});

test('with no Home agent chosen the last used agent is used, else the first ready, else a plain refusal', async () => {
  await admitVoiceRequest(context({ last: { harnessId: 'pi', modelId: null } }), 'x', name);
  expect(ensureTask).toHaveBeenLastCalledWith('scope', { conversationId: null, harnessId: 'pi', modelId: null }, false);
  await admitVoiceRequest(context(), 'x', name);
  expect(ensureTask).toHaveBeenLastCalledWith('scope', { conversationId: null, harnessId: 'codex', modelId: null }, false);
  await expect(admitVoiceRequest(context({ ready: [] }), 'x', name)).rejects.toThrow(NO_AGENT_READY);
});

test('the project chat that is open is offered as the target with its own agent', async () => {
  const admission = await admitVoiceRequest(projectContext({
    openChat: { conversationId: 'chat-7', agent: { harnessId: 'codex', modelId: 'gpt-5' } },
  }), 'fix the test', name);
  expect(ensureProject).toHaveBeenCalledWith({ conversationId: 'chat-7', harnessId: 'codex', modelId: 'gpt-5' });
  expect(loadSaved).not.toHaveBeenCalled();
  await admission.submit();
  expect(submitProject).toHaveBeenCalledWith(withBrief('fix the test'), [], 'fix the test', { binding: { sessionId: 'chat-1' } });
});

test('an agent picked on the call is requested for the open chat, so the session rules start a new chat', async () => {
  await admitVoiceRequest(projectContext({
    openChat: { conversationId: 'chat-7', agent: { harnessId: 'codex', modelId: null } },
    pick: { harnessId: 'pi', modelId: null },
  }), 'x', name);
  expect(ensureProject).toHaveBeenCalledWith({ conversationId: 'chat-7', harnessId: 'pi', modelId: null });
});

test('with no chat open the project saved agent decides, and it is read only then', async () => {
  loadSaved.mockResolvedValue({ harnessId: 'codex', modelId: 'gpt-5' });
  await admitVoiceRequest(projectContext(), 'x', name);
  expect(loadSaved).toHaveBeenCalledTimes(1);
  expect(ensureProject).toHaveBeenCalledWith({ conversationId: null, harnessId: 'codex', modelId: 'gpt-5' });
});

test('a saved agent that is not ready is named and nothing is created', async () => {
  loadSaved.mockResolvedValue({ harnessId: 'gone', modelId: null });
  await expect(admitVoiceRequest(projectContext(), 'x', name)).rejects.toThrow("Gone Agent isn't ready");
  expect(ensureProject).not.toHaveBeenCalled();
});

test('a project destination with no project open says so', async () => {
  await expect(admitVoiceRequest(context({ destination: { kind: 'project', repositoryId: 'r', repositoryName: 'v' } }), 'x', name))
    .rejects.toThrow(NO_PROJECT_OPEN);
});

test('a refusal is spoken as written, and an unexpected error is replaced by a safe sentence', async () => {
  const reports: Array<[string, string]> = [];
  const report = (kind: string, text: string): void => { reports.push([kind, text]); };
  await runAdmittedTurn({ admit: async () => { throw new VoiceRefusal(TASKS_LOADING); }, report });
  await runAdmittedTurn({ admit: async () => { throw new Error('ECONNRESET /Users/me/secret'); }, report });
  expect(reports).toEqual([['failed', TASKS_LOADING], ['failed', COULDNT_START]]);
  expect(turn.run).not.toHaveBeenCalled();
});

test('an admitted request is followed from the conversation that was prepared', async () => {
  const submit = vi.fn(async () => undefined);
  const report = vi.fn();
  await runAdmittedTurn({ admit: async () => ({ sessionId: 'task-1', submit }), report });
  expect(turn.run).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'task-1', submit }));
  expect(report).not.toHaveBeenCalled();
});

function teachingPort(order: string[], settled: Promise<void> = Promise.resolve()) {
  return {
    begin: vi.fn(async (id: string) => { order.push(`begin ${id}`); }),
    allowTurn: vi.fn((id: string, _reqId: string, turnId: string) => { order.push(`allowTurn ${id}:${turnId}`); }),
    closeTurn: vi.fn((id: string, turnId: string) => { order.push(`closeTurn ${id}:${turnId}`); }),
    settled: vi.fn(async () => { await settled; order.push('settled'); }),
    finish: vi.fn(async (id: string) => { order.push(`finish ${id}`); }),
  };
}

test('a request that may be taught is granted first, its reports wait for any lesson, and finish runs once after flush', async () => {
  const order: string[] = [];
  const teaching = teachingPort(order);
  turn.run.mockImplementationOnce(async ({
    onTurn,
    report,
  }: {
    onTurn?: (turnId: string) => void;
    report: (k: string, t: string) => void;
  }) => {
    onTurn?.('turn-1');
    order.push('turn');
    report('progress', 'Looking.');
    report('done', 'Explained.');
  });
  const sent: string[] = [];
  await runAdmittedTurn({
    admit: async () => ({ sessionId: 'task-1', submit: async () => undefined }),
    report: (kind, text) => { sent.push(`${kind}:${text}`); order.push(`said ${kind}`); },
    teaching,
  });
  expect(order).toEqual([
    'begin task-1',
    'allowTurn task-1:turn-1',
    'turn',
    'closeTurn task-1:turn-1',
    'settled',
    'said progress',
    'settled',
    'said done',
    'finish task-1',
  ]);
  expect(sent).toEqual(['progress:Looking.', 'done:Explained.']);
});

test('if teaching cannot be set up the request still runs as plain work, with nothing held back', async () => {
  const order: string[] = [];
  const teaching = { ...teachingPort(order), begin: vi.fn(async () => { throw new Error('no'); }) };
  const report = vi.fn();
  const submit = vi.fn(async () => undefined);
  await runAdmittedTurn({ admit: async () => ({ sessionId: 'task-1', submit }), report, teaching });
  const { report: given } = turn.run.mock.calls[0]![0] as { report: (kind: string, text: string) => void };
  given('progress', 'Looking.');
  expect(report).toHaveBeenCalledWith('progress', 'Looking.');
  expect(teaching.settled).not.toHaveBeenCalled();
  expect(teaching.finish).not.toHaveBeenCalled();
});

test('a failed turn also winds a lesson up at once, so a failure is not left waiting on one still being written', async () => {
  const order: string[] = [];
  const teaching = teachingPort(order);
  turn.run.mockImplementationOnce(async ({
    onTurn,
    report,
  }: {
    onTurn?: (turnId: string) => void;
    report: (k: string, t: string) => void;
  }) => {
    onTurn?.('turn-1');
    report('failed', 'It broke.');
  });
  await runAdmittedTurn({ admit: async () => ({ sessionId: 'task-1', submit: async () => undefined }), report: vi.fn(), teaching });
  expect(order).toEqual(['begin task-1', 'allowTurn task-1:turn-1', 'closeTurn task-1:turn-1', 'settled', 'finish task-1']);
});

const lessonReply = 'Here is the lesson.\n\n```exec-ui\n<lesson title="T"><scene say="One."><text>a</text></scene></lesson>\n```\n\nWant more depth?';

test('a result with views is spoken as its words only, and as a pointer to the screen when it was all picture', async () => {
  const sent: string[] = [];
  turn.run.mockImplementationOnce(async ({ report }: { report: (k: string, t: string) => void }) => {
    report('done', lessonReply);
    report('done', '```exec-ui\n<lesson title="T"/>\n```');
    report('done', 'Plain words.');
    report('progress', '```exec-ui is a word here');
  });
  await runAdmittedTurn({
    admit: async () => ({ sessionId: 'task-1', submit: async () => undefined }),
    report: (kind, text) => { sent.push(`${kind}:${text}`); },
  });
  expect(sent).toEqual([
    'done:Here is the lesson.\n\nWant more depth?',
    `done:${ON_SCREEN}`,
    'done:Plain words.',
    'progress:```exec-ui is a word here',
  ]);
});

test('the Console is told which conversation a lesson began in, and only when it can show one', async () => {
  const onLesson = vi.fn();
  turn.run.mockImplementationOnce(async (turnArgs: { onLesson?: () => void }) => { turnArgs.onLesson?.(); });
  await runAdmittedTurn({ admit: async () => ({ sessionId: 'task-1', submit: async () => undefined }), report: vi.fn(), onLesson });
  expect(onLesson).toHaveBeenCalledWith('task-1');

  await runAdmittedTurn({ admit: async () => ({ sessionId: 'task-1', submit: async () => undefined }), report: vi.fn() });
  expect(turn.run.mock.calls.at(-1)![0].onLesson).toBeUndefined();
});

test('a request that cannot start never asks for teaching', async () => {
  const teaching = teachingPort([]);
  await runAdmittedTurn({ admit: async () => { throw new VoiceRefusal(TASKS_LOADING); }, report: vi.fn(), teaching });
  expect(teaching.begin).not.toHaveBeenCalled();
});

test('the agent is told a request was spoken and may teach with a lesson, and never to edit files to do it', () => {
  expect(withBrief('why is the sky blue')).toBe(`${VOICE_BRIEF}\n\nwhy is the sky blue`);
  expect(VOICE_BRIEF).toMatch(/teach it with a lesson/);
  expect(VOICE_BRIEF).toMatch(/Never edit files/);
});

const startElsewhere = vi.fn(async (): Promise<Ready> => ({ binding: { sessionId: 'elsewhere-1' } }));
const submitElsewhere = vi.fn(async () => undefined);
const loadSavedElsewhere = vi.fn(async () => null as { harnessId: string; modelId: string | null } | null);
const projects = [
  { repositoryId: 'r1', repositoryName: 'vox', threadId: 't1' },
  { repositoryId: 'r2', repositoryName: 'site', threadId: 't2' },
  { repositoryId: 'r3', repositoryName: 'empty', threadId: null },
];
const elsewhere = (over: Partial<NonNullable<AdmissionContext<Ready>['other']>> = {}): AdmissionContext<Ready> => context({
  destination: { kind: 'project', repositoryId: 'r2', repositoryName: 'site' },
  project: { ...project, openChat: { conversationId: 'chat-7', agent: { harnessId: 'codex', modelId: null } } },
  other: { projects, pick: null, loadSaved: loadSavedElsewhere, start: startElsewhere, submit: submitElsewhere, ...over },
});

test('work for another project starts a new chat in that project and never touches the open chat', async () => {
  loadSavedElsewhere.mockResolvedValue({ harnessId: 'pi', modelId: null });
  const admission = await admitVoiceRequest(elsewhere(), 'add a footer', name);
  expect(startElsewhere).toHaveBeenCalledWith('t2', { harnessId: 'pi', modelId: null });
  expect(ensureProject).not.toHaveBeenCalled();
  expect(loadSavedElsewhere).toHaveBeenCalledWith('r2');
  expect(admission.sessionId).toBe('elsewhere-1');
  await admission.submit();
  expect(submitElsewhere).toHaveBeenCalledWith(withBrief('add a footer'), [], 'add a footer', { binding: { sessionId: 'elsewhere-1' } });
});

test('the open chat agent does not leak into another project: its own pick, saved or last agent decides', async () => {
  loadSavedElsewhere.mockResolvedValue(null);
  await admitVoiceRequest(elsewhere({ pick: { harnessId: 'pi', modelId: null } }), 'x', name);
  expect(startElsewhere).toHaveBeenCalledWith('t2', { harnessId: 'pi', modelId: null });
  expect(loadSavedElsewhere).not.toHaveBeenCalled();
  startElsewhere.mockClear();
  await admitVoiceRequest(elsewhere(), 'x', name);
  expect(startElsewhere).toHaveBeenCalledWith('t2', { harnessId: 'codex', modelId: null });
});

test('a project with no worktree is refused by name, and nothing is created', async () => {
  const context3 = elsewhere();
  await expect(admitVoiceRequest({ ...context3, destination: { kind: 'project', repositoryId: 'r3', repositoryName: 'empty' } }, 'x', name))
    .rejects.toThrow(noWorktreeSentence('empty'));
  expect(startElsewhere).not.toHaveBeenCalled();
});

test('a project that is not known, or no way to reach others, is refused plainly', async () => {
  await expect(admitVoiceRequest({ ...elsewhere(), destination: { kind: 'project', repositoryId: 'gone', repositoryName: 'gone' } }, 'x', name))
    .rejects.toThrow(NO_PROJECT_OPEN);
  await expect(admitVoiceRequest({ ...elsewhere(), other: null }, 'x', name)).rejects.toThrow(NO_PROJECT_OPEN);
  expect(startElsewhere).not.toHaveBeenCalled();
});

test('an agent chosen for another project that is not ready is refused, never replaced', async () => {
  await expect(admitVoiceRequest(elsewhere({ pick: { harnessId: 'gone', modelId: null } }), 'x', name)).rejects.toThrow(/Gone Agent/);
  expect(startElsewhere).not.toHaveBeenCalled();
});

const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('requests spoken back to back are handed over one at a time, not together', async () => {
  const order: string[] = [];
  const admit = inOrder(async (text) => {
    order.push(`prepare ${text}`);
    await later(10);
    return { sessionId: text, submit: async () => { await later(10); order.push(`sent ${text}`); } };
  });
  // The second cannot have been prepared before the first was sent.
  await Promise.all([admit('a'), admit('b')].map(async (pending) => (await pending).submit()));
  expect(order).toEqual(['prepare a', 'sent a', 'prepare b', 'sent b']);
});

test('a request that fails to prepare does not block the next one', async () => {
  let calls = 0;
  const admit = inOrder(async () => {
    calls += 1;
    if (calls === 1) throw new VoiceRefusal('nope');
    return { sessionId: 's', submit: async () => undefined };
  });
  await expect(admit('a')).rejects.toThrow('nope');
  await expect((await admit('b')).submit()).resolves.toBeUndefined();
});

test('a request that is never sent releases the others after the hold, and a failed send releases at once', async () => {
  const admit = inOrder(async () => ({ sessionId: 's', submit: async () => undefined }), 20);
  await admit('never sent');
  const started = Date.now();
  await admit('next');
  expect(Date.now() - started).toBeGreaterThanOrEqual(15);

  const failing = inOrder(async () => ({ sessionId: 's', submit: async () => { throw new Error('send failed'); } }), 5_000);
  await expect((await failing('a')).submit()).rejects.toThrow('send failed');
  const quick = Date.now();
  await failing('b');
  expect(Date.now() - quick).toBeLessThan(1_000);
});
