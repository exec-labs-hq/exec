import { expect, test, vi } from 'vitest';
import { registerStudioCommandHandlers } from '../host/studio-commands-handlers.js';
import type { CommandHandler, PlaywrightTauriHost } from '../host/tauri-host.js';

function fixture() {
  const handlers = new Map<string, CommandHandler>();
  const tasks: Array<() => Promise<unknown>> = [];
  const call = vi.fn(async (_op: string, _args: Record<string, unknown>) => ({}));
  const emit = vi.fn(async () => {});
  registerStudioCommandHandlers({
    studio: { call, projectsById: new Map([['cp_test', {}]]) }, state: { fapi: { userId: 'owner' } },
    registerHandler: (name: string, handler: CommandHandler) => handlers.set(name, handler),
    scheduleTask: (_delay: number, task: () => Promise<unknown>) => tasks.push(task), emit,
  } as unknown as PlaywrightTauriHost);
  return { call, emit, tasks, invoke: (name: string, args: Record<string, unknown>) => handlers.get(name)!(args, 'console') };
}
const identity = { thread_id: 'wt-main', project_id: 'cp_test', harness_id: 'codex' };

test('Canvas harness edits belong to the native-created run, which ends only after closure', async () => {
  const f = fixture();
  const created = await f.invoke('canvas_harness_session_create', identity) as { runId: string; ready: { binding: { sessionId: string } } };
  await f.invoke('canvas_harness_session_send', { ...identity, session_id: created.ready.binding.sessionId, text: 'Create a hero frame.' });
  expect(f.call.mock.calls.filter(([op]) => op === 'run.begin')).toHaveLength(1);
  expect(f.call).toHaveBeenCalledWith('run.begin', expect.objectContaining({ actor: `agent:${created.runId}` }));
  expect(f.call).toHaveBeenCalledWith('tool.call', expect.objectContaining({ runId: created.runId }));
  expect(f.call.mock.calls.some(([op]) => op === 'run.end')).toBe(false);
});

test('Canvas harness emits a correlated terminal turn so the actual UI can settle and undo', async () => {
  const f = fixture();
  const created = await f.invoke('canvas_harness_session_create', identity) as { ready: { binding: { sessionId: string } } };
  const sessionId = created.ready.binding.sessionId;
  await f.invoke('canvas_harness_session_send', { ...identity, session_id: sessionId, text: 'Create a hero frame.' });
  await Promise.all(f.tasks.map((task) => task()));
  expect(f.emit).toHaveBeenCalledWith('harness:event', expect.objectContaining({ sessionId, bindingGeneration: 1,
    event: expect.objectContaining({ kind: 'turn', status: 'completed' }) }));
});

test('a Canvas harness session cannot mutate another project', async () => {
  const f = fixture();
  const created = await f.invoke('canvas_harness_session_create', identity) as { ready: { binding: { sessionId: string } } };
  await expect(f.invoke('canvas_harness_session_send', { ...identity, project_id: 'cp_other', session_id: created.ready.binding.sessionId, text: 'Move frame.' })).rejects.toThrow();
});

test('only a retained completed Canvas run can be undone', async () => {
  const f = fixture();
  await expect(f.invoke('studio_run_undo', { project_id: 'cp_test', run_id: 'missing' })).rejects.toThrow();
  const created = await f.invoke('canvas_harness_session_create', identity) as { runId: string };
  await expect(f.invoke('studio_run_undo', { project_id: 'cp_test', run_id: created.runId })).rejects.toThrow();
});

test('concurrent Canvas startup reserves its bounded slot before awaiting the child', async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  f.call.mockImplementation(async () => { await gate; return {}; });
  const attempts = Array.from({ length: 129 }, () => Promise.resolve(f.invoke('canvas_harness_session_create', identity)));
  const settled = Promise.allSettled(attempts);
  try { expect(f.call).toHaveBeenCalledTimes(128); }
  finally { release(); await settled; }
});
