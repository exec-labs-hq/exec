import { useCallback, useEffect, useRef, useState } from 'react';
import type { PersonalIdentity } from '../../../entities/harness/model/personal-appearance.js';
import { harnessPersonalIdentityGet, harnessPersonalIdentityUpdate, type PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import type { PersonalBotBinding } from '../components/PersonalBotHeader.js';
import { subscribePersonalIdentityChanges } from '../model/personal-identity-changes.js';

const PORT = { get: harnessPersonalIdentityGet, update: harnessPersonalIdentityUpdate };
interface Snapshot { owner: string; identity: PersonalBotIdentity | null; readOnly: boolean; failed: boolean }

/** Native resolves ownership. Renderer snapshots cannot cross an account or conversation boundary. */
export function usePersonalBotIdentity(
  accountId: string | null, conversationId: string, revision: string | undefined,
  onSaved?: (identity: PersonalIdentity) => void,
): { binding: PersonalBotBinding | null; failed: boolean } {
  const owner = JSON.stringify([accountId, conversationId]);
  const current = useRef(owner);
  current.current = owner;
  const saved = useRef(onSaved);
  saved.current = onSaved;
  const sequence = useRef(0);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (!accountId) return;
    let live = true;
    const refresh = (): void => {
      const ticket = ++sequence.current;
      void PORT.get(conversationId).then(result => {
        if (!live || ticket !== sequence.current || current.current !== owner) return;
        if (result.ok) setSnapshot({ owner, identity: result.identity, readOnly: false, failed: false });
        else if (result.code === 'read_only' && result.identity) setSnapshot({ owner, identity: result.identity, readOnly: true, failed: false });
        else setSnapshot({ owner, identity: null, readOnly: false, failed: true });
      }).catch(() => {
        if (live && ticket === sequence.current && current.current === owner) setSnapshot({ owner, identity: null, readOnly: false, failed: true });
      });
    };
    const unsubscribe = subscribePersonalIdentityChanges(accountId, conversationId, refresh);
    refresh();
    return () => { live = false; unsubscribe(); };
  }, [accountId, conversationId, owner, revision]);
  const apply = useCallback((identity: PersonalIdentity) => {
    if (current.current !== owner || identity.conversationId !== conversationId) return;
    sequence.current += 1;
    setSnapshot(current => current?.owner === owner && current.identity
      ? { owner, identity: { ...current.identity, ...identity }, readOnly: false, failed: false } : current);
    saved.current?.(identity);
  }, [owner, conversationId]);
  if (!accountId || snapshot?.owner !== owner || !snapshot.identity) return { binding: null, failed: snapshot?.owner === owner && snapshot.failed };
  const { scopeId, harnessId, modelId } = snapshot.identity;
  return { binding: { accountId, identity: snapshot.identity, engine: { scopeId, harnessId, modelId }, port: PORT, readOnly: snapshot.readOnly, onSaved: apply }, failed: false };
}
