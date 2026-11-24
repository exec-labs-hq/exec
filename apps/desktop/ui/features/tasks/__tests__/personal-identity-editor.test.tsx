import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import type {
  PersonalIdentity,
  PersonalIdentityPort,
  PersonalIdentityResult,
} from '../../../entities/harness/model/personal-appearance.js';
import { buildPatch, descriptionProblem, draftFrom, titleProblem } from '../model/identity-editor.js';
import { usePersonalIdentityEditor, type PersonalIdentityEditor } from '../runtime/usePersonalIdentityEditor.js';

const cleanups: Array<() => void> = [];
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); });

const identity = (id: string, title = 'Research', isDefault = true): PersonalIdentity => ({
  conversationId: id, title, appearance: { preset: 'teal', isDefault },
});

function deferred() {
  let resolve!: (value: PersonalIdentityResult) => void;
  const promise = new Promise<PersonalIdentityResult>((r) => { resolve = r; });
  return { promise, resolve };
}

function mount(initial: { accountId: string; identity: PersonalIdentity }, port: PersonalIdentityPort, onSaved: (identity: PersonalIdentity) => void = vi.fn()) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(() => { act(() => root.unmount()); host.remove(); });
  const ref: { current: PersonalIdentityEditor | null } = { current: null };
  function Probe(props: typeof initial): null {
    ref.current = usePersonalIdentityEditor({ ...props, port, onSaved });
    return null;
  }
  const render = (props: typeof initial) => act(async () => root.render(<Probe {...props} />));
  return { ref, render, onSaved, initial };
}

test('patch carries only changed fields, and null resets appearance', () => {
  const base = identity('a');
  expect(buildPatch(base, { description: '', title: ' Research ', appearance: 'default' })).toBeNull();
  expect(buildPatch(base, { description: '', title: 'Design', appearance: 'default' })).toEqual({ title: 'Design' });
  expect(buildPatch(base, { description: '', title: 'Research', appearance: 'coral' })).toEqual({ appearance: 'coral' });
  expect(buildPatch(base, { description: '', title: 'Research', appearance: 'octagon-teal' })).toEqual({ appearance: 'octagon-teal' });
  expect(buildPatch(identity('a', 'Research', false), { description: '', title: 'Research', appearance: 'default' })).toEqual({ appearance: null });
});

test('composed equivalent of a stored legacy preset stays clean while a new shape or default commit saves', async () => {
  const legacyCoral: PersonalIdentity = {
    conversationId: 'a', title: 'Research', appearance: { preset: 'coral', isDefault: false },
  };
  expect(buildPatch(legacyCoral, { description: '', title: 'Research', appearance: 'wedge-coral' })).toBeNull();
  expect(buildPatch(legacyCoral, { description: '', title: 'Research', appearance: 'pill-coral' })).toEqual({ appearance: 'pill-coral' });
  const update = vi.fn<PersonalIdentityPort['update']>();
  const { ref, render } = mount({ accountId: 'u1', identity: legacyCoral }, { get: vi.fn(), update });
  await render({ accountId: 'u1', identity: legacyCoral });
  act(() => ref.current!.setDraft({ ...ref.current!.draft, appearance: 'wedge-coral' }));
  expect(ref.current!.dirty).toBe(false);
});

test('description edits are a distinct patch and old bots start with empty context', () => {
  const base = identity('a');
  expect(draftFrom(base).description).toBe('');
  expect(buildPatch(base, { ...draftFrom(base), description: '  Help me research engineering decisions.  ' }))
    .toEqual({ description: 'Help me research engineering decisions.' });
  expect(buildPatch({ ...base, description: 'Old context' }, { ...draftFrom(base), description: '' }))
    .toEqual({ description: '' });
});

test('a failed Save keeps the edits and shows recovery copy, then a retry succeeds', async () => {
  const update = vi.fn<PersonalIdentityPort['update']>()
    .mockResolvedValueOnce({ ok: false, code: 'failed' })
    .mockResolvedValueOnce({ ok: true, identity: { ...identity('a', 'Design'), description: 'Compare the evidence.', appearance: { preset: 'coral', isDefault: false } } });
  const { ref, render, onSaved } = mount({ accountId: 'u1', identity: identity('a') }, { get: vi.fn(), update });
  await render({ accountId: 'u1', identity: identity('a') });
  act(() => ref.current!.setDraft({ description: 'Compare the evidence.', title: 'Design', appearance: 'coral' }));
  await act(async () => { await ref.current!.save(); });
  expect(update).toHaveBeenCalledWith('a', { title: 'Design', description: 'Compare the evidence.', appearance: 'coral' });
  expect(ref.current!.error).toMatch(/Couldn't save/);
  expect(ref.current!.draft).toEqual({ description: 'Compare the evidence.', title: 'Design', appearance: 'coral' });
  expect(onSaved).not.toHaveBeenCalled();
  await act(async () => { await ref.current!.save(); });
  expect(ref.current!.error).toBeNull();
  expect(onSaved).toHaveBeenCalledTimes(1);
});

test('a late result for a previous bot or account never applies', async () => {
  const slow = deferred();
  const update = vi.fn<PersonalIdentityPort['update']>().mockReturnValueOnce(slow.promise);
  const { ref, render, onSaved } = mount({ accountId: 'u1', identity: identity('a') }, { get: vi.fn(), update });
  await render({ accountId: 'u1', identity: identity('a') });
  act(() => ref.current!.setDraft({ description: '', title: 'Design', appearance: 'default' }));
  let pending!: Promise<void>;
  const commitEffort = vi.fn();
  act(() => { pending = ref.current!.save(commitEffort); });
  expect(ref.current!.saving).toBe(true);
  await render({ accountId: 'u1', identity: identity('b', 'Other') });
  expect(ref.current!.saving).toBe(false);
  expect(ref.current!.draft.title).toBe('Other');
  await act(async () => { slow.resolve({ ok: true, identity: identity('a', 'Design') }); await pending; });
  expect(onSaved).not.toHaveBeenCalled();
  expect(commitEffort).not.toHaveBeenCalled();
  expect(ref.current!.draft.title).toBe('Other');
  expect(ref.current!.error).toBeNull();
});

test('an account change drops edits and in-flight state', async () => {
  const update = vi.fn<PersonalIdentityPort['update']>().mockReturnValue(new Promise(() => {}));
  const { ref, render } = mount({ accountId: 'u1', identity: identity('a') }, { get: vi.fn(), update });
  await render({ accountId: 'u1', identity: identity('a') });
  act(() => ref.current!.setDraft({ description: '', title: 'Edited', appearance: 'rose' }));
  act(() => { void ref.current!.save(); });
  await render({ accountId: 'u2', identity: identity('a') });
  expect(ref.current!.saving).toBe(false);
  expect(ref.current!.draft).toEqual({ description: '', title: 'Research', appearance: 'default' });
});

test('an empty name cannot be saved', async () => {
  const update = vi.fn<PersonalIdentityPort['update']>();
  const { ref, render } = mount({ accountId: 'u1', identity: identity('a') }, { get: vi.fn(), update });
  await render({ accountId: 'u1', identity: identity('a') });
  act(() => ref.current!.setDraft({ description: '', title: '   ', appearance: 'default' }));
  await act(async () => { await ref.current!.save(); });
  expect(ref.current!.titleError).not.toBeNull();
  expect(update).not.toHaveBeenCalled();
});

test('two Save calls in the same tick have one native mutation', async () => {
  const slow = deferred();
  const update = vi.fn<PersonalIdentityPort['update']>().mockReturnValue(slow.promise);
  const { ref, render } = mount({ accountId: 'u1', identity: identity('a') }, { get: vi.fn(), update });
  await render({ accountId: 'u1', identity: identity('a') });
  act(() => ref.current!.setDraft({ description: '', title: 'Design', appearance: 'default' }));
  let first!: Promise<void>;
  let second!: Promise<void>;
  act(() => { first = ref.current!.save(); second = ref.current!.save(); });
  expect(update).toHaveBeenCalledOnce();
  await act(async () => { slow.resolve({ ok: true, identity: identity('a', 'Design') }); await Promise.all([first, second]); });
});

test('an effort-only save commits before closing without mutating bot identity', async () => {
  const update = vi.fn<PersonalIdentityPort['update']>();
  const events: string[] = [];
  const { ref, render } = mount({ accountId: 'u1', identity: identity('a') }, { get: vi.fn(), update }, () => events.push('closed'));
  await render({ accountId: 'u1', identity: identity('a') });
  await act(async () => ref.current!.save(() => events.push('effort')));
  expect(events).toEqual(['effort', 'closed']);
  expect(update).not.toHaveBeenCalled();
});

test('a failed identity save never applies staged effort', async () => {
  const update = vi.fn<PersonalIdentityPort['update']>().mockResolvedValue({ ok: false, code: 'failed' });
  const { ref, render, onSaved } = mount({ accountId: 'u1', identity: identity('a') }, { get: vi.fn(), update });
  const commitEffort = vi.fn();
  await render({ accountId: 'u1', identity: identity('a') });
  act(() => ref.current!.setDraft({ ...ref.current!.draft, title: 'Edited' }));
  await act(async () => ref.current!.save(commitEffort));
  expect(commitEffort).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
});

test('external identity changes refresh clean drafts and block overwriting a dirty draft', async () => {
  const update = vi.fn<PersonalIdentityPort['update']>();
  const { ref, render } = mount({ accountId: 'u1', identity: identity('a') }, { get: vi.fn(), update });
  await render({ accountId: 'u1', identity: identity('a') });
  await render({ accountId: 'u1', identity: identity('a', 'Renamed elsewhere') });
  expect(ref.current!.draft.title).toBe('Renamed elsewhere');
  expect(ref.current!.dirty).toBe(false);
  act(() => ref.current!.setDraft({ description: '', title: 'My edit', appearance: 'rose' }));
  await render({ accountId: 'u1', identity: identity('a', 'Changed again') });
  await act(async () => ref.current!.save());
  expect(update).not.toHaveBeenCalled();
  expect(ref.current!.draft.title).toBe('My edit');
  expect(ref.current!.error).toMatch(/changed/);
});


test('name validation matches the native forty-eight grapheme limit', () => {
  expect(titleProblem('🧑‍🚀'.repeat(48))).toBeNull();
  expect(titleProblem('🧑‍🚀'.repeat(49))).toContain('48');
  expect(titleProblem('   ')).not.toBeNull();
});

test('description validation accepts multiline instructions and bounds Unicode input', () => {
  expect(descriptionProblem('Use examples.\n\tBe concise.')).toBeNull();
  expect(descriptionProblem('🧠'.repeat(4_000))).toBeNull();
  expect(descriptionProblem('🧠'.repeat(4_001))).not.toBeNull();
  expect(descriptionProblem('Hidden\u0000instructions')).not.toBeNull();
  expect(titleProblem('Hidden\nname')).not.toBeNull();
});

test('a description refresh cannot overwrite a dirty draft or be overwritten by its save', async () => {
  const update = vi.fn<PersonalIdentityPort['update']>();
  const original = { ...identity('a'), description: 'Original role' };
  const { ref, render } = mount({ accountId: 'u1', identity: original }, { get: vi.fn(), update });
  await render({ accountId: 'u1', identity: original });
  act(() => ref.current!.setDraft({ ...ref.current!.draft, description: 'My local instructions' }));
  await render({ accountId: 'u1', identity: { ...original, description: 'Updated elsewhere' } });
  await act(async () => ref.current!.save());
  expect(ref.current!.draft.description).toBe('My local instructions');
  expect(ref.current!.conflicted).toBe(true);
  expect(update).not.toHaveBeenCalled();
});
