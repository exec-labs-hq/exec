import { useEffect, useState } from 'react';

import {
  harnessPersonalDestinationPage,
  harnessPersonalIdentityGet,
  type PersonalBotIdentity,
} from '../../../platform/tauri/harness/personal-identity.js';
import { MAX_BOT_PLACES } from '../model/place-choices.js';
import { subscribePersonalIdentityChanges } from '../../tasks/personal-identity-public.js';

interface Snapshot {
  accountId: string;
  selectedId: string | null;
  items: readonly PersonalBotIdentity[];
  selected: PersonalBotIdentity | null;
  status: 'ready' | 'unavailable' | 'failed';
}

/** A bounded metadata projection, never an execution authority or second destination owner. */
export function usePersonalDestinations(
  accountId: string | null,
  selectedId: string | null,
  enabled: boolean,
  revision?: unknown,
): { items: readonly PersonalBotIdentity[]; selected: PersonalBotIdentity | null; status: 'loading' | Snapshot['status'] } {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (!enabled || !accountId) { setSnapshot(null); return; }
    let current = true;
    let sequence = 0;
    const refresh = (): void => {
      const ticket = ++sequence;
      void Promise.allSettled([
        harnessPersonalDestinationPage({ limit: MAX_BOT_PLACES }),
        selectedId ? harnessPersonalIdentityGet(selectedId) : Promise.resolve(null),
      ]).then(([pageResult, detailResult]) => {
        if (!current || ticket !== sequence) return;
        const detail = detailResult.status === 'fulfilled' ? detailResult.value : null;
        const page = pageResult.status === 'fulfilled' ? pageResult.value : {items: [], nextCursor: null};
        const selected = detail?.ok ? detail.identity : null;
        const items = selected && !page.items.some(item => item.conversationId === selected.conversationId)
          ? [...page.items.slice(0, MAX_BOT_PLACES - 1), selected] : page.items;
        const failed = detailResult.status === 'rejected';
        setSnapshot(previous => {
          const same = previous?.accountId === accountId && previous.selectedId === selectedId;
          return {
            accountId, selectedId,
            items: pageResult.status === 'rejected' && same ? previous.items : items,
            selected: failed && same ? previous.selected : selected,
            status: failed ? 'failed' : selectedId && !selected ? 'unavailable' : 'ready',
          };
        });
      }).catch(() => {
        if (current && ticket === sequence) setSnapshot({ accountId, selectedId, items: [], selected: null, status: 'failed' });
      });
    };
    const unsubscribe = selectedId ? subscribePersonalIdentityChanges(accountId, selectedId, refresh) : undefined;
    refresh();
    return () => { current = false; unsubscribe?.(); };
  }, [accountId, selectedId, enabled, revision]);
  if (!enabled || !accountId || snapshot?.accountId !== accountId) {
    return { items: [], selected: null, status: 'loading' };
  }
  if (snapshot.selectedId !== selectedId) {
    if (selectedId === null) return { items: snapshot.items, selected: null, status: 'ready' };
    const optimistic = snapshot.items.find(item => item.conversationId === selectedId) ?? null;
    return { items: snapshot.items, selected: optimistic, status: optimistic ? 'ready' : 'loading' };
  }
  return { items: snapshot.items, selected: snapshot.selected, status: snapshot.status };
}
