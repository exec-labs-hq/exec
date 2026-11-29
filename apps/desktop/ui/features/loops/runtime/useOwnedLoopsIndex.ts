import { useCallback, useEffect, useRef, useState } from 'react';
import { loopList } from '../api.js';
import { on } from '../../../platform/tauri/events.js';
import { onSshHostsChanged } from '../../../platform/tauri/hosts.js';
import type { LoopsContextValue, LoopsStatus } from '../model/runtime.js';

interface Owner {id: string | null; request: number; active: boolean}
interface Snapshot {owner: Owner | null; loops: LoopsContextValue['loops']; status: LoopsStatus}

/** Personal snapshots belong to one account epoch, including A -> B -> A. */
export function useOwnedLoopsIndex(userId: string | null): LoopsContextValue {
  const owner = useRef<Owner>({id: userId, request: 0, active: false});
  if (owner.current.id !== userId) owner.current = {id: userId, request: 0, active: false};
  const [snapshot, setSnapshot] = useState<Snapshot>({owner: null, loops: [], status: 'ready'});
  const refresh = useCallback(async () => {
    const account = owner.current;
    if (!account.id || !account.active) return;
    const request = ++account.request;
    const current = () => owner.current === account && account.active && account.request === request;
    try {
      const loops = await loopList();
      if (current()) setSnapshot({owner: account, loops, status: 'ready'});
    } catch {
      if (current()) setSnapshot((previous) => ({owner: account,
        loops: previous.owner === account ? previous.loops : [], status: 'error'}));
    }
  }, []);
  useEffect(() => {
    const account = owner.current;
    account.active = true;
    if (!account.id) {
      setSnapshot({owner: account, loops: [], status: 'ready'});
      return () => {account.active = false;};
    }
    void refresh();
    const hint = () => {if (owner.current === account && account.active) void refresh();};
    const listeners = [
      on('exec://loops-changed', hint),
      on('exec://loop-run-changed', hint),
      onSshHostsChanged(hint),
      on('service:health', (payload) => {
        if (payload?.service === 'core' && payload.state === 'healthy') hint();
      }),
    ];
    for (const listener of listeners) void listener.catch(() => {});
    return () => {
      account.active = false; ++account.request;
      // Registration may finish after cleanup; release that late listener too.
      for (const listener of listeners) void listener.then((off) => off()).catch(() => {});
    };
  }, [refresh, userId]);
  // Effects run after render. Never publish a previous owner's snapshot meanwhile.
  const visible = snapshot.owner === owner.current ? snapshot : {loops: [], status: userId ? 'loading' as const : 'ready' as const};
  return {loops: visible.loops, status: visible.status, refresh};
}
