import { beforeEach, expect, test, vi } from 'vitest';

import { withBrief } from '../../model/brief.js';
import { noWorktreeSentence, type ReadyAgent } from '../../model/destination.js';
import {
  admitVoiceRequest,
  inOrder,
  NO_PROJECT_OPEN,
  VoiceRefusal,
  type AdmissionContext,
} from '../voice-admission.js';

interface Ready { binding: { sessionId: string } }
const codex: ReadyAgent = { harnessId: 'codex', name: 'Codex', models: ['gpt-5'] };
const pi: ReadyAgent = { harnessId: 'pi', name: 'Pi', models: [] };
const name = (id: string): string => ({ codex: 'Codex', pi: 'Pi', gone: 'Gone Agent' })[id] ?? id;

const ensureTask = vi.fn(async (): Promise<Ready> => ({ binding: { sessionId: 'task-1' } }));
const submitTask = vi.fn(async () => undefined);
const ensureProject = vi.fn(async (): Promise<Ready> => ({ binding: { sessionId: 'chat-1' } }));
const submitProject = vi.fn(async () => undefined);
const loadSaved = vi.fn(async () => null as { harnessId: string; modelId: string | null } | null);
const startElsewhere = vi.fn(async (): Promise<Ready> => ({ binding: { sessionId: 'elsewhere-1' } }));
const submitElsewhere = vi.fn(async () => undefined);
const loadSavedElsewhere = vi.fn(async () => null as { harnessId: string; modelId: string | null } | null);

const projects = [
  { repositoryId: 'r1', repositoryName: 'vox', threadId: 't1' },
  { repositoryId: 'r2', repositoryName: 'site', threadId: 't2' },
  { repositoryId: 'r3', repositoryName: 'empty', threadId: null },
];
const project = {
  repositoryId: 'r1',
  openChat: { conversationId: 'chat-7', agent: { harnessId: 'codex', modelId: null } },
  pick: null as { harnessId: string; modelId: string | null } | null,
  loadSaved,
  ensure: ensureProject,
  submit: submitProject,
};
const elsewhere = (over: Partial<NonNullable<AdmissionContext<Ready>['other']>> = {}): AdmissionContext<Ready> => ({
  destination: { kind: 'project', repositoryId: 'r2', repositoryName: 'site' },
  ready: [codex, pi],
  last: null,
  tasks: { scopeId: 'scope', openTask: null, homeAgent: null, ensure: ensureTask, submit: submitTask },
  project,
  other: { projects, pick: null, loadSaved: loadSavedElsewhere, start: startElsewhere, submit: submitElsewhere, ...over },
});

beforeEach(() => {
  vi.clearAllMocks();
  loadSaved.mockResolvedValue(null);
  loadSavedElsewhere.mockResolvedValue(null);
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

test('the note about a drawn-on picture reaches the agent in the brief and never the chat text', async () => {
  const admission = await admitVoiceRequest(elsewhere(), 'fix this', name, '[note]');
  await admission.submit();
  expect(submitElsewhere).toHaveBeenCalledWith(withBrief('fix this', '[note]'), [], 'fix this', expect.anything());
});

test('the open chat agent does not leak into another project: its own pick, saved or last agent decides', async () => {
  await admitVoiceRequest(elsewhere({ pick: { harnessId: 'pi', modelId: null } }), 'x', name);
  expect(startElsewhere).toHaveBeenCalledWith('t2', { harnessId: 'pi', modelId: null });
  expect(loadSavedElsewhere).not.toHaveBeenCalled();
  startElsewhere.mockClear();
  await admitVoiceRequest(elsewhere(), 'x', name);
  expect(startElsewhere).toHaveBeenCalledWith('t2', { harnessId: 'codex', modelId: null });
});

test('a project with no worktree is refused by name, and nothing is created', async () => {
  await expect(admitVoiceRequest({ ...elsewhere(), destination: { kind: 'project', repositoryId: 'r3', repositoryName: 'empty' } }, 'x', name))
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
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
};

test('requests spoken back to back are handed over one at a time, not together', async () => {
  const order: string[] = [];
  const gateA = deferred();
  const sendA = deferred();
  const admit = inOrder(async (text) => {
    order.push(`prepare ${text}`);
    if (text === 'a') await gateA.promise;
    return {
      sessionId: text,
      submit: async () => {
        if (text === 'a') await sendA.promise;
        order.push(`sent ${text}`);
      },
    };
  });
  const pA = admit('a').then((r) => r.submit());
  const pB = admit('b').then((r) => r.submit());
  await Promise.resolve();
  expect(order).toEqual(['prepare a']);
  gateA.resolve();
  await Promise.resolve();
  expect(order).toEqual(['prepare a']);
  sendA.resolve();
  await Promise.all([pA, pB]);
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
  vi.useFakeTimers();
  try {
    const admit = inOrder(async () => ({ sessionId: 's', submit: async () => undefined }), 20);
    await admit('never sent');
    let nextResolved = false;
    const nextPromise = admit('next').then(() => { nextResolved = true; });
    await vi.advanceTimersByTimeAsync(19);
    expect(nextResolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await nextPromise;
    expect(nextResolved).toBe(true);

    const failing = inOrder(async () => ({ sessionId: 's', submit: async () => { throw new Error('send failed'); } }), 5_000);
    await expect((await failing('a')).submit()).rejects.toThrow('send failed');
    await expect(failing('b')).resolves.toBeDefined();
  } finally {
    vi.useRealTimers();
  }
});
