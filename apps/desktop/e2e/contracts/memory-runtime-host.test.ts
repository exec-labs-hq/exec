import { afterEach, expect, test } from 'vitest';
import { noteReadRef, touchNoteExternally } from '../host/memory-notes.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

const hosts: PlaywrightTauriHost[] = [];
afterEach(async () => { await Promise.all(hosts.splice(0).map((host) => host.dispose())); });
const create = () => { const host = new PlaywrightTauriHost(); hosts.push(host); return host; };
const call = (host: PlaywrightTauriHost, command: string, args = {}) =>
  host.invoke('console', command, args) as Promise<Record<string, any>>;
function seedConflict(host: PlaywrightTauriHost) {
  Object.assign(host.state.memory, { recoveryConflicts: [{
    operation_id: 'interrupted-1', state: 'conflict',
    targets: [{ note_id: 'mem-1', intended_body: 'Interrupted replacement.' }],
  }] });
}

test('a chat is identified by its session and carries the same state everywhere', async () => {
  const host = create();
  const { chats } = await call(host, 'memory_processing_status');
  const { trajectory } = await call(host, 'memory_trajectory_get', { trajectory_id: chats[0].processing.trajectory_id });
  expect(chats[0].native_session_id).toBe(trajectory.native_session_id);
  expect(trajectory.processing).toEqual(chats[0].processing);
  expect(await call(host, 'memory_chat_processing', { trajectory_ids: [trajectory.id, 'absent'] }))
    .toEqual([chats[0].processing]);
});

test('process answers with the chat\'s new state and leaves a running chat alone', async () => {
  const host = create();
  const started = await call(host, 'memory_trajectory_process', { trajectory_id: 'traj-1' });
  expect(started).toMatchObject({ state: 'waiting', can_process: false, can_skip: true, reason: null });
  expect(await call(host, 'memory_trajectory_process', { trajectory_id: 'traj-1' })).toEqual(started);
  await expect(call(host, 'memory_trajectory_process', { trajectory_id: 'missing' })).rejects.toMatchObject({ code: 'not_found' });
});

test('skip answers with the new state, and an unconfirmed result stays protected', async () => {
  const host = create();
  const skipped = await call(host, 'memory_trajectory_skip', { trajectory_id: 'traj-1' });
  expect(skipped).toMatchObject({ state: 'skipped', can_process: true, can_skip: false });
  expect(await call(host, 'memory_trajectory_skip', { trajectory_id: 'traj-1' })).toEqual(skipped);
  host.state.memory.processing.set('traj-1', 'couldnt_finish', { reason: 'idempotency_outcome_unknown' });
  expect(await call(host, 'memory_trajectory_process', { trajectory_id: 'traj-1' })).toMatchObject({ state: 'couldnt_finish' });
  expect(await call(host, 'memory_trajectory_skip', { trajectory_id: 'traj-1' })).toMatchObject({ state: 'skipped', can_process: false });
});

test('the status lists attention first, finished chats separately, and exec work for every project', async () => {
  const host = create();
  host.state.memory.processing.addBackground({ id: 'index', kind: 'index', title: 'Memory index', state: 'failed' });
  const failing = await call(host, 'memory_processing_status', { project_id: 'repo-1' });
  expect(failing.chats).toMatchObject([{ processing: { state: 'couldnt_finish' } }]);
  expect(failing.background).toMatchObject([{ id: 'index', state: 'failed' }]);
  await call(host, 'memory_processing_retry', { job_id: 'index' });
  expect((await call(host, 'memory_processing_status', {})).background[0].state).toBe('queued');
  host.state.memory.processing.set('traj-1', 'done', { result: { finished_at: 1, suggested: 1, already_known: false, blocked_by_archive: false } });
  const settled = await call(host, 'memory_processing_status', {});
  expect(settled.chats).toEqual([]);
  expect(settled.recent).toMatchObject([{ processing: { state: 'done' } }]);
});

test('manual source sync queues work without pretending collection has completed', async () => {
  const host = create();
  const before = structuredClone(await call(host, 'memory_source_list'));
  const sync = await call(host, 'memory_sync_start', { source_id: 'src-codex' });
  expect(sync).toMatchObject({ is_syncing: true, queued_sources_count: 1, active_sources_count: 0 });
  expect(sync.sources).toMatchObject([{ source_id: 'src-codex', status: 'queued', reason: 'manual_sync_now' }]);
  expect(await call(host, 'memory_source_list')).toEqual(before);
});

test('interrupted changes are listed and block note writes until explicitly resolved', async () => {
  const host = create(); seedConflict(host);
  const note = host.state.memory.notes[0]!;
  const detail = await call(host, 'memory_get', { memory_id: note.id });
  expect(detail.recovery_conflicts).toMatchObject([{ operation_id: 'interrupted-1', targets: [{
    current_body: note.body, intended_body: 'Interrupted replacement.',
  }] }]);
  await expect(call(host, 'memory_archive', { memory_id: note.id, read_ref: note.read_ref })).rejects.toMatchObject({ code: 'conflict' });
  const args = { operation_id: 'interrupted-1', resolution_token: detail.recovery_conflicts[0].resolution_token, read_ref: note.read_ref };
  const before = structuredClone(note);
  await expect(call(host, 'memory_conflict_resolve', args)).resolves.toEqual({ resolved: true });
  await expect(call(host, 'memory_conflict_resolve', args)).resolves.toEqual({ resolved: true });
  expect(note).toEqual(before);
  const resolved = await call(host, 'memory_get', { memory_id: note.id });
  expect(resolved.recovery_conflicts).toEqual([]);
  expect(resolved.events.filter((event: { action: string }) => event.action === 'recovery_resolved')).toMatchObject([{
    action: 'recovery_resolved', detail: { interrupted_operation_id: 'interrupted-1', resolution: 'kept_current' },
  }]);
  await expect(call(host, 'memory_archive', { memory_id: note.id, read_ref: note.read_ref })).resolves.toMatchObject({ status: 'archived' });
});

test('recovery rejects missing operations, stale anchor references and changed snapshot tokens', async () => {
  const host = create(); seedConflict(host);
  const note = host.state.memory.notes[0]!;
  const stale = structuredClone(note.read_ref);
  const args = { operation_id: 'interrupted-1', resolution_token: 'forged', read_ref: stale };
  await expect(call(host, 'memory_conflict_resolve', { ...args, operation_id: 'absent' })).rejects.toMatchObject({ code: 'not_found' });
  const detail = await call(host, 'memory_get', { memory_id: note.id });
  const token = detail.recovery_conflicts[0].resolution_token;
  touchNoteExternally(note, host.state.nowSec + 1, { body: 'New current content.' });
  await expect(call(host, 'memory_conflict_resolve', { ...args, resolution_token: token })).rejects.toMatchObject({ code: 'conflict' });
  await expect(call(host, 'memory_conflict_resolve', { ...args, read_ref: note.read_ref, resolution_token: token })).rejects.toMatchObject({ code: 'conflict' });
  expect(note.body).toBe('New current content.');
});

test('recovery tokens cover all targets and cannot authorize an unrelated note', async () => {
  const host = create(); seedConflict(host);
  const note = host.state.memory.notes[0]!;
  const other = structuredClone(note);
  other.id = 'mem-2';
  touchNoteExternally(other, host.state.nowSec, { body: 'Another note.' });
  host.state.memory.notes.push(other);
  const detail = await call(host, 'memory_get', { memory_id: note.id });
  const args = { operation_id: 'interrupted-1', resolution_token: detail.recovery_conflicts[0].resolution_token, read_ref: other.read_ref };
  await expect(call(host, 'memory_conflict_resolve', args)).rejects.toMatchObject({ code: 'unauthorized' });
  host.state.memory.recoveryConflicts[0]!.targets.push({ note_id: other.id, intended_body: 'Second intended body.' });
  const multiple = await call(host, 'memory_get', { memory_id: note.id });
  touchNoteExternally(other, host.state.nowSec + 1, { body: 'Second current file changed.' });
  await expect(call(host, 'memory_conflict_resolve', {
    ...args, read_ref: note.read_ref, resolution_token: multiple.recovery_conflicts[0].resolution_token,
  })).rejects.toMatchObject({ code: 'conflict' });
  expect(note.revision).toBe(1);
});

test('an unavailable affected file exposes no usable recovery token', async () => {
  const host = create(); seedConflict(host);
  host.state.memory.recoveryConflicts[0]!.targets[0]!.unavailable = true;
  const detail = await call(host, 'memory_get', { memory_id: 'mem-1' });
  expect(detail.recovery_conflicts).toEqual([{ operation_id: 'interrupted-1', resolution_token: null, targets: [] }]);
  await expect(call(host, 'memory_conflict_resolve', {
    operation_id: 'interrupted-1', resolution_token: '', read_ref: host.state.memory.notes[0]!.read_ref,
  })).rejects.toMatchObject({ code: 'conflict' });
});

test('purging imported source data removes its trajectories and preserves user memories', async () => {
  const host = create();
  const before = structuredClone(host.state.memory.notes);
  await call(host, 'memory_source_data_delete', { source_id: 'src-codex' });
  expect((await call(host, 'memory_trajectory_list')).trajectories).toEqual([]);
  expect((await call(host, 'memory_overview')).total_trajectory_count).toBe(0);
  expect(host.state.memory.notes).toEqual(before);
});

test('identical content and revisions still identify different anchor notes', async () => {
  const host = create(); seedConflict(host);
  const other = structuredClone(host.state.memory.notes[0]!);
  other.id = 'mem-identical';
  other.read_ref = noteReadRef(other);
  host.state.memory.notes.push(other);
  const detail = await call(host, 'memory_get', { memory_id: 'mem-1' });
  await expect(call(host, 'memory_conflict_resolve', {
    operation_id: 'interrupted-1', resolution_token: detail.recovery_conflicts[0].resolution_token,
    read_ref: other.read_ref,
  })).rejects.toMatchObject({ code: 'unauthorized' });
});

test('source refresh and import enqueue work and cancellation settles that same queue', async () => {
  const host = create();
  await call(host, 'memory_source_refresh', { source_id: 'src-codex' });
  expect((await call(host, 'memory_sync_status')).sources).toMatchObject([{ reason: 'manual_refresh', status: 'queued' }]);
  await expect(call(host, 'memory_import_start', { source_id: 'src-codex' })).resolves.toEqual({
    source_id: 'src-codex', phase: 'queued', completed_units: 0, total_units: null, is_terminal: false, error: null,
  });
  expect((await call(host, 'memory_import_status', { source_id: 'src-codex' })).is_terminal).toBe(false);
  await expect(call(host, 'memory_import_cancel', { source_id: 'src-codex' })).resolves.toEqual({
    source_id: 'src-codex', phase: 'cancelled', completed_units: null, total_units: null, is_terminal: true, error: null,
  });
  expect((await call(host, 'memory_sync_status')).is_syncing).toBe(false);
});
