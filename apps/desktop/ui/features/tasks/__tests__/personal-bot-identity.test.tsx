import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PersonalBotIdentity, PersonalBotIdentityResult } from '../../../platform/tauri/harness/personal-identity.js';
import { usePersonalBotIdentity } from '../runtime/usePersonalBotIdentity.js';
import { usePersonalIdentityEditor, type PersonalIdentityEditor } from '../runtime/usePersonalIdentityEditor.js';

const native = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalIdentityGet: native.get, harnessPersonalIdentityUpdate: native.update,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let current: ReturnType<typeof usePersonalBotIdentity>;
const saved = vi.fn();
beforeEach(() => { vi.clearAllMocks(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const identity = (id: string, title = id): PersonalBotIdentity => ({
  conversationId: id, title, scopeId: 'personal', harnessId: 'codex', modelId: null,
  appearance: { preset: 'teal', isDefault: true },
});
function deferred() {
  let resolve!: (result: PersonalBotIdentityResult) => void;
  const promise = new Promise<PersonalBotIdentityResult>(done => { resolve = done; });
  return { promise, resolve };
}
function Probe(props: { account: string; id: string; revision?: string }): null {
  current = usePersonalBotIdentity(props.account, props.id, props.revision, saved);
  return null;
}
const render = (account: string, id: string, revision?: string) => act(async () => root.render(<Probe account={account} id={id} revision={revision} />));

test('a delayed previous-account lookup cannot expose or replace the current bot', async () => {
  const old = deferred();
  native.get.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ ok: true, identity: identity('b') });
  await render('account-a', 'a');
  expect(current.binding).toBeNull();
  await render('account-b', 'b');
  expect(current.binding?.identity.conversationId).toBe('b');
  await act(async () => old.resolve({ ok: true, identity: identity('a') }));
  expect(current.binding?.identity.conversationId).toBe('b');
});

test('a canonical Save wins over an older metadata refresh without waiting for list hydration', async () => {
  const refresh = deferred();
  native.get.mockResolvedValueOnce({ ok: true, identity: identity('a') }).mockReturnValueOnce(refresh.promise);
  await render('account', 'a', 'v1');
  await render('account', 'a', 'v2');
  await act(async () => current.binding?.onSaved(identity('a', 'Renamed')));
  expect(current.binding?.identity.title).toBe('Renamed');
  expect(saved).toHaveBeenCalledOnce();
  await act(async () => refresh.resolve({ ok: true, identity: identity('a', 'Old name') }));
  expect(current.binding?.identity.title).toBe('Renamed');
});

test('an obsolete editor callback cannot update another account or refresh its list', async () => {
  native.get.mockResolvedValueOnce({ ok: true, identity: identity('a') }).mockResolvedValueOnce({ ok: true, identity: identity('b') });
  await render('account-a', 'a');
  const old = current.binding!;
  await render('account-b', 'b');
  await act(async () => old.onSaved(identity('a', 'Stale')));
  expect(current.binding?.identity.title).toBe('b');
  expect(saved).not.toHaveBeenCalled();
});

test('a description-only sidebar save refreshes the same bot already open in another surface', async () => {
  const original = { ...identity('a'), description: 'Original instructions' };
  const updated = { ...original, description: 'New instructions' };
  native.get.mockResolvedValueOnce({ ok: true, identity: original }).mockResolvedValue({ ok: true, identity: updated });
  native.update.mockResolvedValue({ ok: true, identity: updated });
  let editor!: PersonalIdentityEditor;
  function Both(): null {
    current = usePersonalBotIdentity('account', 'a', undefined);
    editor = usePersonalIdentityEditor({ accountId: 'account', identity: original,
      port: { get: native.get, update: native.update }, onSaved: vi.fn() });
    return null;
  }
  await act(async () => root.render(<Both />));
  expect(current.binding?.identity.description).toBe('Original instructions');
  act(() => editor.setDraft({ ...editor.draft, description: updated.description }));
  await act(async () => editor.save());
  expect(current.binding?.identity.description).toBe('New instructions');
  expect(native.get).toHaveBeenCalledTimes(2);
});

test.each([{ accountId: 'other-account', conversationId: 'a' }, { accountId: 'account', conversationId: 'b' }])(
  'saving another bot owner $accountId/$conversationId does not refresh the open identity', async ({ accountId, conversationId }) => {
    const original = { ...identity('a'), description: 'Open bot instructions' };
    const changed = { ...identity(conversationId), description: 'Unrelated instructions' };
    native.get.mockResolvedValue({ ok: true, identity: original });
    native.update.mockResolvedValue({ ok: true, identity: changed });
    let editor!: PersonalIdentityEditor;
    function Both(): null {
      current = usePersonalBotIdentity('account', 'a', undefined);
      editor = usePersonalIdentityEditor({ accountId, identity: identity(conversationId),
        port: { get: native.get, update: native.update }, onSaved: vi.fn() });
      return null;
    }
    await act(async () => root.render(<Both />));
    act(() => editor.setDraft({ ...editor.draft, description: changed.description }));
    await act(async () => editor.save());
    expect(current.binding?.identity.description).toBe(original.description);
    expect(native.get).toHaveBeenCalledTimes(1);
  },
);

test('an archived personal bot retains a read-only identity binding instead of disappearing as failed', async () => {
  const archived = { ...identity('archived-bot', 'Tax Helper'), description: 'Keep receipts organized.' };
  native.get.mockResolvedValueOnce({ ok: false, code: 'read_only', identity: archived });
  await render('account-a', 'archived-bot');
  expect(current.failed).toBe(false);
  expect(current.binding?.readOnly).toBe(true);
  expect(current.binding?.identity).toEqual(archived);
});
