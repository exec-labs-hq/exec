import { useCallback, useEffect, useMemo, useState } from 'react';

import { mergeState } from '../model/resolve.js';
import { peekViewState, readViewState, writeViewState } from '../model/state-store.js';
import type { UiValue } from '../model/types.js';

type Values = Record<string, UiValue>;

/**
 * Live values for a view's `@state`. The declared start values come from the document; what the person
 * changed is kept on top of them, and remembered under `storeKey` when there is one.
 */
export function useViewState(storeKey: string | null, initial: Values): [Values, (name: string, value: UiValue) => void] {
  const [entry, setEntry] = useState<{ key: string | null; overrides: Values }>(() => ({
    key: storeKey,
    overrides: storeKey ? readViewState(storeKey) : {},
  }));
  const overrides = entry.key === storeKey ? entry.overrides : (storeKey ? peekViewState(storeKey) : {});
  useEffect(() => {
    if (entry.key !== storeKey) setEntry({ key: storeKey, overrides: storeKey ? readViewState(storeKey) : {} });
  }, [entry.key, storeKey]);
  useEffect(() => {
    if (storeKey && entry.key === storeKey && Object.keys(entry.overrides).length > 0) {
      writeViewState(storeKey, { ...peekViewState(storeKey), ...entry.overrides });
    }
  }, [storeKey, entry]);
  const state = useMemo(() => mergeState(initial, overrides), [initial, overrides]);
  const setValue = useCallback((name: string, value: UiValue) => {
    setEntry((current) => {
      const base = current.key === storeKey ? current.overrides : (storeKey ? peekViewState(storeKey) : {});
      return { key: storeKey, overrides: { ...base, [name]: value } };
    });
  }, [storeKey]);
  return [state, setValue];
}
