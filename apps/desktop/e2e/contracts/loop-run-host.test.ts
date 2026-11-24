import { afterEach, expect, test, vi } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import type { LoopResumeReceipt, LoopRunSnapshot } from '../../ui/features/loops/model/run-page.js';

const hosts: PlaywrightTauriHost[] = [];
afterEach(async () => { await Promise.all(hosts.splice(0).map((host) => host.dispose())); });
function fixture(): PlaywrightTauriHost {
  const host = new PlaywrightTauriHost();
  hosts.push(host);
  return host;
}
const get = (host: PlaywrightTauriHost, runId = 'run-1', loopId = 'loop-1') =>
  host.invoke('console', 'loop_run_get', { loop_id: loopId, run_id: runId }) as Promise<LoopRunSnapshot>;
const history = async (host: PlaywrightTauriHost) => {
  const result = await host.invoke('console', 'loop_run_list', { loop_id: 'loop-1' }) as { items: unknown[] };
  return result.items;
};
const resume = (host: PlaywrightTauriHost, request = 'resume-1', extra = {}) => host.invoke('console', 'loop_run_start', {
  loop_id: 'loop-1', resume_pursuit_id: 'pursuit-1', request_id: request, message: 'Keep compatibility columns.', ...extra,
}) as Promise<LoopResumeReceipt>;

test('resume creates a new pursuit and bound conversation while preserving the source result', async () => {
  const host = fixture();
  const before = await get(host);
  expect(await history(host)).toMatchObject([{ id: before.run.id, waitingOnPerson: true }]);
  expect(before.run).toMatchObject({ verdict: 'blocked' });
  const receipt = await resume(host);
  expect(receipt.admitted).toBe(true);
  expect(receipt.runId).not.toBe(before.run.id);
  const source = await get(host);
  expect(source.run.resumedBy).toBe(receipt.runId);
  expect(source.pause).toEqual(before.pause);
  expect(source.report).toBe(before.report);
  expect(source.workspace).toEqual(before.workspace);
  expect(source.run.phase).toBe('settled');
  expect(await history(host)).toMatchObject([
    { id: receipt.runId, waitingOnPerson: false },
    { id: before.run.id, waitingOnPerson: false },
  ]);
  await expect.poll(async () => (await get(host, receipt.runId!)).run.phase).toBe('running');
  const next = await get(host, receipt.runId!);
  expect(next.run.pursuitId).toBe(next.run.id);
  expect(next.workspace?.threadId).toBe(before.workspace?.threadId);
  expect(next.workspace?.conversationId).toBeTruthy();
  expect(next.workspace?.conversationId).not.toBe(before.workspace?.conversationId);
  expect(next.pause).toBeNull();
  const conversation = await host.invoke('console', 'harness_conversation_open', { conversation_id: next.workspace!.conversationId });
  expect(conversation).toMatchObject({ binding: { id: next.workspace!.conversationId, threadId: before.workspace!.threadId } });
});

test('concurrent retries of one receipt create exactly one pursuit and session', async () => {
  const host = fixture();
  const [first, retried] = await Promise.all([resume(host), resume(host)]);
  expect(first).toMatchObject({ admitted: true, reasonCode: null });
  expect(retried).toEqual({ runId: first.runId, admitted: false, reasonCode: 'already_running' });
  await expect.poll(() => host.getInvocations('harness_session_create').length).toBe(1);
  const history = await host.invoke('console', 'loop_run_list', { loop_id: 'loop-1' }) as { items: { id: string }[] };
  expect(history.items.map((run) => run.id)).toEqual([first.runId, 'run-1']);
});

test('read responses cannot mutate owned run history', async () => {
  const host = fixture();
  const first = await get(host);
  first.pause!.title = 'renderer mutation';
  first.events[0]!.text = 'renderer mutation';
  expect((await get(host)).pause!.title).toBe('Waiting for your answer');
  expect((await get(host)).events[0]!.text).toBe('Run #1 started.');
});

test.each([{ run_id: 'missing', loop_id: 'loop-1' }, { run_id: 'run-1', loop_id: 'missing' }])('refuses unknown or cross-loop run reads %#', async (args) => {
  await expect(fixture().invoke('console', 'loop_run_get', args)).rejects.toMatchObject({ code: 'loop_unavailable' });
});

test.each([{ request_id: '' }, { request_id: '🙂'.repeat(33) }, { message: '' }, { message: 'x'.repeat(4097) }, { ignored: true }])('validates resume input before mutation %#', async (extra) => {
  const host = fixture();
  await expect(resume(host, 'resume-1', extra)).rejects.toMatchObject({ code: 'invalid_request' });
  expect((await get(host)).run.resumedBy).toBeNull();
});

test('a pause the person chose survives resuming a pursuit', async () => {
  const host = fixture();
  const loop = host.state.loops.definitions[0]!;
  loop.state = 'paused';
  loop.pause = { source: 'user', reason: null, pursuitId: null } as never;
  await resume(host);
  expect(loop.state).toBe('paused');
  expect(loop.pause).toMatchObject({ source: 'user' });
  expect((await get(host)).loop.pauseSource).toBe('user');
});

test('an unrelated live pursuit is returned without linking the paused source', async () => {
  const host = fixture();
  const manual = await host.invoke('console', 'loop_run_start', { loop_id: 'loop-1', request_id: 'manual-1' }) as LoopResumeReceipt;
  const receipt = await resume(host);
  expect(receipt).toEqual({ runId: manual.runId, admitted: false, reasonCode: 'already_running' });
  expect((await get(host)).run.resumedBy).toBeNull();
});

test('a removed resume workspace is refused without clearing its source pause', async () => {
  const host = fixture();
  host.state.workspace.threads = host.state.workspace.threads.filter((thread) => thread.id !== 'wt-main');
  expect(await resume(host)).toEqual({ runId: null, admitted: false, reasonCode: 'workspace_removed' });
  expect((await get(host)).pause).not.toBeNull();
});

test('admission freezes agent settings before asynchronous workspace binding', async () => {
  const host = fixture();
  await resume(host);
  host.state.loops.definitions[0]!.harnessId = 'claude_code';
  host.state.loops.definitions[0]!.modelId = 'claude-opus-4-5';
  await expect.poll(() => host.getInvocations('harness_session_create').length).toBe(1);
  expect(host.getInvocations('harness_session_create')[0]!.args).toMatchObject({ harness_id: 'codex', model_id: 'gpt-5.2-codex' });
});

test('bounded admission retains existing receipts rather than evicting them', async () => {
  const host = fixture();
  vi.spyOn(host, 'scheduleTask').mockImplementation(() => {});
  let first: LoopResumeReceipt | null = null;
  for (let index = 0; index < 127; index++) {
    const definition = structuredClone(host.state.loops.definitions[0]!);
    definition.loopId = `capacity-${index}`;
    host.state.loops.definitions.push(definition);
    const receipt = await host.invoke('console', 'loop_run_start', { loop_id: definition.loopId, request_id: `capacity-${index}` }) as LoopResumeReceipt;
    first ??= receipt;
  }
  const definition = structuredClone(host.state.loops.definitions[0]!);
  definition.loopId = 'capacity-full';
  host.state.loops.definitions.push(definition);
  await expect(host.invoke('console', 'loop_run_start', { loop_id: 'capacity-full', request_id: 'capacity-full' })).rejects.toMatchObject({ code: 'loops_unavailable' });
  expect(await host.invoke('console', 'loop_run_start', { loop_id: 'capacity-0', request_id: 'capacity-0' })).toEqual({ runId: first!.runId, admitted: false, reasonCode: 'already_running' });
});
