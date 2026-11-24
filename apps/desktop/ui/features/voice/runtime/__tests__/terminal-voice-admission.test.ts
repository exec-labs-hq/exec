import { beforeEach, expect, test, vi } from 'vitest';
import { TerminalPromptNotSent } from '../../../terminal/public.js';
import { withTerminalBrief } from '../../model/brief.js';
import { admitVoiceRequest, inOrder, runAdmittedTurn, type AdmissionContext, type VoiceAdmission } from '../voice-admission.js';

const managed = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('../delegated-turn.js', () => ({ runDelegatedTurn: managed.run }));
const agent = { id: 'terminal:curated:antigravity', name: 'AGY', icon: 'antigravity', acceptsLaunchPrompt: true };
const choice = { kind: 'terminal' as const, harnessId: agent.id, modelId: null };
const ensure = vi.fn(async () => ({ binding: { sessionId: 'managed' } }));
const deliver = vi.fn(async () => undefined);
type Context = AdmissionContext<{ binding: { sessionId: string } }>;
const context = (kind: 'tasks' | 'project' = 'project'): Context & { terminal: NonNullable<Context['terminal']> } => ({
  destination: kind === 'tasks' ? { kind: 'tasks' as const } : { kind: 'project' as const, repositoryId: 'r', repositoryName: 'Exec' },
  ready: [{ harnessId: 'pi', name: 'Pi', models: [] }], last: null,
  tasks: { openTask: null, homeAgent: null, ensure, submit: vi.fn() },
  project: null, other: null,
  terminal: { choice, agents: () => [agent], threadId: (id: string) => id === 'r' ? 'thread-r' : null, deliver },
});
beforeEach(() => vi.clearAllMocks());

test('a terminal selection requires an explicit project and never falls back to a managed Task', async () => {
  await expect(admitVoiceRequest(context('tasks'), 'read the README', id => id)).rejects.toThrow(/Choose a project/);
  expect(ensure).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});

test('a terminal selection uses the project terminal port without creating a managed conversation', async () => {
  const admission = await admitVoiceRequest(context(), 'read the README', id => id);
  expect(admission).toMatchObject({ kind: 'terminal', sessionId: null });
  expect(ensure).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  await admission.submit();
  expect(deliver).toHaveBeenCalledWith(agent, withTerminalBrief('read the README'), 'thread-r');
});

test('a managed terminal without argv support opens without a prompt and reports that nothing was sent', async () => {
  const openCode = { id: 'terminal:managed:opencode', name: 'OpenCode', icon: 'opencode', acceptsLaunchPrompt: false };
  const ports = context();
  ports.terminal.choice = { ...choice, harnessId: openCode.id };
  ports.terminal.agents = () => [openCode];
  const openTerminal = vi.fn(async () => { throw new TerminalPromptNotSent(openCode.name); });
  ports.terminal.deliver = openTerminal;
  const report = vi.fn();

  await runAdmittedTurn({ admit: () => admitVoiceRequest(ports, 'Read the README', id => id), report });

  expect(openTerminal.mock.calls).toEqual([[openCode, '', 'thread-r']]);
  expect(report.mock.calls).toEqual([['failed', 'Your message was not sent. You can send it from the OpenCode terminal.']]);
  expect(ensure).not.toHaveBeenCalled();
});

test('a drawn-on picture note goes ahead of the words a terminal agent is given', async () => {
  const admission = await admitVoiceRequest(context(), 'fix this', id => id, '[note]');
  await admission.submit();
  expect(deliver).toHaveBeenCalledWith(agent, withTerminalBrief('fix this', '[note]'), 'thread-r');
});

test('terminal readiness and the target worktree are checked without substituting a chat agent', async () => {
  const ports = context();
  ports.terminal.agents = () => [];
  await expect(admitVoiceRequest(ports, 'x', id => id)).rejects.toThrow(/isn't ready/);
  ports.terminal.agents = () => [agent];
  ports.terminal.threadId = () => null;
  await expect(admitVoiceRequest(ports, 'x', id => id)).rejects.toThrow(/worktree/);
  expect(ensure).not.toHaveBeenCalled();
});

test('terminal handoff reports only confirmed opening, without a managed turn listener or teaching', async () => {
  let finish!: () => void;
  const submit = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const report = vi.fn();
  const teaching = { begin: vi.fn(async () => undefined), finish: vi.fn(async () => undefined), settled: vi.fn(async () => undefined) };
  const admission = { kind: 'terminal' as const, sessionId: null, message: 'Opened AGY with your request. Follow its terminal for progress.', submit };
  const running = runAdmittedTurn({ admit: async () => admission, report, teaching });
  await Promise.resolve(); await Promise.resolve();
  expect(submit).toHaveBeenCalledTimes(1);
  expect(report).not.toHaveBeenCalled();
  expect(managed.run).not.toHaveBeenCalled();
  expect(teaching.begin).not.toHaveBeenCalled();
  finish(); await running;
  expect(report).toHaveBeenCalledWith('done', admission.message);
});

test('failed terminal opening never reports delivery or managed work completion', async () => {
  const report = vi.fn();
  await runAdmittedTurn({
    admit: async () => ({ kind: 'terminal', sessionId: null, message: 'Opened AGY.', submit: async () => { throw new Error('native failed'); } }),
    report,
  });
  expect(report).toHaveBeenCalledWith('failed', expect.any(String));
  expect(report).not.toHaveBeenCalledWith('done', expect.anything());
  expect(managed.run).not.toHaveBeenCalled();
});

test('serialized admission preserves the terminal tag instead of passing it to managed chat dispatch', async () => {
  const admit = inOrder(async (): Promise<VoiceAdmission> => ({ kind: 'terminal', sessionId: null, message: 'Opened AGY.', submit: async () => undefined }));
  const result = await admit('x');
  expect(result).toMatchObject({ kind: 'terminal', sessionId: null });
  await result.submit();
});

test('a terminal tag without its dispatch port is refused before managed session preparation', async () => {
  const ports: Context = context();
  delete ports.terminal;
  const projectEnsure = vi.fn(async () => ({ binding: { sessionId: 'wrong-managed-path' } }));
  ports.ready = [{ harnessId: choice.harnessId, name: 'AGY', models: [] }];
  ports.project = { repositoryId: 'r', pick: choice, openChat: null, loadSaved: async () => null, ensure: projectEnsure, submit: vi.fn() };
  await expect(admitVoiceRequest(ports, 'x', id => id)).rejects.toThrow(/terminal agent/);
  expect(projectEnsure).not.toHaveBeenCalled();
});
