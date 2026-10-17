import { afterEach, describe, expect, test } from 'vitest';
import { touchNoteExternally } from '../host/memory-notes.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

const hosts: PlaywrightTauriHost[] = [];
afterEach(async () => { await Promise.all(hosts.splice(0).map((host) => host.dispose())); });

function newHost(): PlaywrightTauriHost {
  const host = new PlaywrightTauriHost();
  hosts.push(host);
  return host;
}
const call = (host: PlaywrightTauriHost, command: string, args: Record<string, unknown>) =>
  host.invoke('console', command, args) as Promise<Record<string, any>>;

const FULL_EDIT = {
  title: 'Moved title', body: 'Moved body', labels: ['a', 'b'], applies_when: 'When moving',
  refs: ['x.ts', 'y.ts'], scope_kind: 'user_global', scope_id: null,
};

describe('memory note read_ref optimistic concurrency', () => {
  test.each(['memory_update', 'memory_archive', 'memory_restore'])('%s rejects a missing read_ref', async (command) => {
    const host = newHost();
    await expect(call(host, command, { memory_id: 'mem-1', ...FULL_EDIT })).rejects.toMatchObject({
      code: 'conflict', message: 'This note changed since you opened it.',
    });
    expect(host.state.memory.notes[0]!.revision).toBe(1);
  });

  test.each(['memory_update', 'memory_archive', 'memory_restore'])('%s rejects a stale read_ref', async (command) => {
    const host = newHost();
    const note = host.state.memory.notes[0]!;
    const stale = structuredClone(note.read_ref);
    touchNoteExternally(note, 1, { body: 'Edited elsewhere' });
    await expect(call(host, command, { memory_id: 'mem-1', read_ref: stale, ...FULL_EDIT })).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(note.title).toBe('Bounded IPC Watchdog Rule');
  });

  test('rejects a reference with the right revision but a different content hash', async () => {
    const host = newHost();
    const ref = { ...host.state.memory.notes[0]!.read_ref, content_hash: 'h-forged' };
    await expect(call(host, 'memory_update', { memory_id: 'mem-1', read_ref: ref, ...FULL_EDIT })).rejects.toMatchObject({ code: 'conflict' });
  });

  test('a fresh update applies every supported field and issues a new matching read_ref', async () => {
    const host = newHost();
    const before = host.state.memory.notes[0]!.read_ref;
    const saved = await call(host, 'memory_update', { memory_id: 'mem-1', read_ref: before, ...FULL_EDIT });
    expect(saved).toMatchObject({ ...FULL_EDIT, revision: 2, scope_id: null });
    expect(saved.read_ref.revision).toBe(2);
    expect(saved.read_ref.read_token).not.toBe(before.read_token);
    expect(saved.read_ref.content_hash).not.toBe(before.content_hash);
    const reread = await call(host, 'memory_get', { memory_id: 'mem-1' });
    expect(reread.memory.read_ref).toEqual(saved.read_ref);
    await expect(call(host, 'memory_update', { memory_id: 'mem-1', read_ref: before, ...FULL_EDIT })).rejects.toMatchObject({ code: 'conflict' });
  });

  test('archive then restore each need the reference issued by the previous write', async () => {
    const host = newHost();
    const archived = await call(host, 'memory_archive', { memory_id: 'mem-1', read_ref: host.state.memory.notes[0]!.read_ref });
    expect(archived.status).toBe('archived');
    await expect(call(host, 'memory_restore', { memory_id: 'mem-1', read_ref: { ...archived.read_ref, revision: 1 } })).rejects.toMatchObject({ code: 'conflict' });
    const restored = await call(host, 'memory_restore', { memory_id: 'mem-1', read_ref: archived.read_ref });
    expect(restored).toMatchObject({ status: 'active', archived_at: null, revision: 3 });
  });

  test('conflictOnNextWrite fails exactly one write even with a fresh reference', async () => {
    const host = newHost();
    host.state.memory.conflictOnNextWrite = true;
    const ref = host.state.memory.notes[0]!.read_ref;
    await expect(call(host, 'memory_update', { memory_id: 'mem-1', read_ref: ref, ...FULL_EDIT })).rejects.toMatchObject({ code: 'conflict' });
    await expect(call(host, 'memory_update', { memory_id: 'mem-1', read_ref: ref, ...FULL_EDIT })).resolves.toMatchObject({ revision: 2 });
  });
});

describe('memory_update draft semantics (native PatchArgs + RawDraft::tidy)', () => {
  const update = (host: PlaywrightTauriHost, patch: Record<string, unknown>) =>
    call(host, 'memory_update', { memory_id: 'mem-1', read_ref: host.state.memory.notes[0]!.read_ref, ...patch });

  test.each([
    ['scope_id without scope_kind', { title: 't', body: 'b', scope_id: 'repo-2' }],
    ['missing title', { body: 'b', scope_kind: 'user_global' }],
    ['project scope without scope_id', { title: 't', body: 'b', scope_kind: 'project' }],
  ])('rejects %s and leaves the note untouched', async (_name, patch) => {
    const host = newHost();
    await expect(update(host, patch)).rejects.toMatchObject({ code: 'invalid_argument', retryable: false });
    expect(host.state.memory.notes[0]).toMatchObject({ revision: 1, scope_id: 'repo-1' });
  });

  test('omitted labels, refs and applies_when reset like a native whole-draft update', async () => {
    const host = newHost();
    const saved = await update(host, { title: 't', body: 'b', scope_kind: 'project', scope_id: ' repo-2 ' });
    expect(saved).toMatchObject({ labels: [], refs: [], applies_when: null, scope_id: 'repo-2' });
  });

  test('a user-global update drops any supplied scope_id', async () => {
    const saved = await update(newHost(), { title: 't', body: 'b', scope_kind: 'user_global', scope_id: 'repo-1' });
    expect(saved).toMatchObject({ scope_kind: 'user_global', scope_id: null });
  });
});

describe('memory settings schema version', () => {
  test('a patch never changes the fixed schema version', async () => {
    const host = newHost();
    const first = await call(host, 'memory_settings_update', { patch: { lessons_per_day: 7 } });
    const second = await call(host, 'memory_settings_update', { patch: { agent_session_write_cap: 2 } });
    expect([first.version, second.version]).toEqual([1, 1]);
    expect(second).toMatchObject({ lessons_per_day: 7, agent_session_write_cap: 2 });
    expect((await call(host, 'memory_settings_get', {})).version).toBe(1);
  });
});
