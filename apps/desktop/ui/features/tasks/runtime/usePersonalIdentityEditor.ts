import { useCallback, useEffect, useRef, useState } from 'react';
import type { PersonalIdentity, PersonalIdentityPort } from '../../../entities/harness/model/personal-appearance.js';
import { buildPatch, descriptionProblem, draftFrom, identityErrorCopy, titleProblem, type IdentityDraft } from '../model/identity-editor.js';
import { notifyPersonalIdentityChange } from '../model/personal-identity-changes.js';

export interface PersonalIdentityEditor {
  draft: IdentityDraft;
  setDraft: (next: IdentityDraft) => void;
  saving: boolean;
  error: string | null;
  titleError: string | null;
  descriptionError: string | null;
  dirty: boolean;
  conflicted: boolean;
  /** Commit a staged model preference only after a successful identity save and before closing. */
  save: (commitPreference?: () => void) => Promise<void>;
  reset: () => void;
}

const fingerprint = (value: PersonalIdentity): string => JSON.stringify([
  value.conversationId, value.title, value.description ?? '', value.appearance.preset, value.appearance.isDefault,
]);
const CHANGED = 'This bot changed while you were editing. Close and reopen the editor to review its latest details.';

/** A draft has a stable baseline. A native refresh cannot turn an untouched field into an edit. */
export function usePersonalIdentityEditor({ accountId, identity, port, onSaved }: {
  accountId: string | null;
  identity: PersonalIdentity;
  port: PersonalIdentityPort;
  onSaved: (identity: PersonalIdentity) => void;
}): PersonalIdentityEditor {
  const owner = JSON.stringify([accountId, identity.conversationId]);
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const [state, setState] = useState(() => ({ owner, baseline: identity, draft: draftFrom(identity) }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const sequence = useRef(0);
  const latest = useRef({ identity, onSaved });
  latest.current = { identity, onSaved };
  const incoming = fingerprint(identity);
  const changedOwner = state.owner !== owner;
  const previousPatch = buildPatch(state.baseline, state.draft);
  const changedIdentity = fingerprint(state.baseline) !== incoming;
  const conflicted = !changedOwner && changedIdentity && previousPatch !== null;
  const baseline = changedOwner || (changedIdentity && !previousPatch) ? identity : state.baseline;
  const draft = baseline === identity && (changedOwner || changedIdentity) ? draftFrom(identity) : state.draft;
  const patch = buildPatch(baseline, draft);
  const titleError = titleProblem(draft.title);
  const descriptionError = descriptionProblem(draft.description);

  useEffect(() => {
    sequence.current += 1;
    savingRef.current = false;
    setSaving(false);
    setError(null);
    setState({ owner, baseline: latest.current.identity, draft: draftFrom(latest.current.identity) });
    return () => { sequence.current += 1; };
  }, [owner]);
  useEffect(() => {
    setState(current => current.owner === owner && buildPatch(current.baseline, current.draft) === null
      ? { owner, baseline: latest.current.identity, draft: draftFrom(latest.current.identity) } : current);
  }, [owner, incoming]);

  const setDraft = useCallback((next: IdentityDraft) => {
    setState(current => ({ ...current, draft: next }));
    setError(null);
  }, []);
  const reset = useCallback(() => {
    setState({ owner, baseline: latest.current.identity, draft: draftFrom(latest.current.identity) });
    setError(null);
  }, [owner]);
  const save = useCallback(async (commitPreference?: () => void) => {
    if (savingRef.current || titleError || descriptionError || (!patch && !commitPreference) || changedOwner || !accountId) return;
    if (conflicted) { setError(CHANGED); return; }
    const ticket = ++sequence.current;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    let result: Awaited<ReturnType<PersonalIdentityPort['update']>>;
    try { result = await (patch ? port.update(identity.conversationId, patch) : Promise.resolve({ ok: true as const, identity })); }
    catch { result = { ok: false, code: 'failed' }; }
    if (ticket !== sequence.current || owner !== currentOwner.current) return;
    savingRef.current = false;
    setSaving(false);
    if (!result.ok) { setError(identityErrorCopy(result.code)); return; }
    setState({ owner, baseline: result.identity, draft: draftFrom(result.identity) });
    commitPreference?.();
    if (patch) notifyPersonalIdentityChange(accountId, identity.conversationId);
    latest.current.onSaved(result.identity);
  }, [titleError, descriptionError, patch, changedOwner, accountId, conflicted, identity.conversationId, owner, port]);

  return { draft, setDraft, saving, error: error ?? (conflicted ? CHANGED : null), titleError, descriptionError,
    dirty: patch !== null, conflicted, save, reset };
}
