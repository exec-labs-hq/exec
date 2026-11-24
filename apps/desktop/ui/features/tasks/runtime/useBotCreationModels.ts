import { useCallback, useEffect, useRef, useState } from 'react';
import type { HarnessCapabilities, HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { getHarnessModelsUnscoped } from '../../../platform/tauri/harness/catalog.js';

export interface BotModelHarness {
  harnessId: string;
  capabilities: Pick<HarnessCapabilities, 'modelSelection'>;
  models: readonly HarnessModel[];
}
const NONE: readonly HarnessModel[] = [];
interface Catalog {
  owner: string;
  models: readonly HarnessModel[];
  status: 'loading' | 'ready' | 'failed';
}

/** A setup dialog discovers only its selected agent's catalog, scoped to its account. */
export function useBotCreationModels(accountId: string | null, harness: BotModelHarness | null) {
  const harnessId = harness?.harnessId ?? null;
  const owner = JSON.stringify([accountId, harnessId]);
  const latestOwner = useRef(owner);
  latestOwner.current = owner;
  const selectable = harness !== null && !['none', 'native_default_only'].includes(harness.capabilities.modelSelection);
  const listed = harness?.models ?? NONE;
  const discover = Boolean(accountId && harnessId && selectable && listed.length === 0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!discover || !harnessId) return;
    let current = true;
    setCatalog({ owner, models: NONE, status: 'loading' });
    void getHarnessModelsUnscoped(harnessId).then(result => {
      if (current && latestOwner.current === owner) setCatalog({ owner, models: result.models, status: 'ready' });
    }, () => {
      if (current && latestOwner.current === owner) setCatalog({ owner, models: NONE, status: 'failed' });
    });
    return () => { current = false; };
  }, [owner, harnessId, discover, attempt]);
  const current = catalog?.owner === owner ? catalog : null;
  return {
    models: listed.length > 0 ? listed : discover ? current?.models ?? NONE : NONE,
    loading: discover && (!current || current.status === 'loading'),
    error: discover && current?.status === 'failed' ? "Couldn't load models. Try again." : null,
    selectable,
    retry,
  };
}
