import { useCallback, useEffect, useMemo, useState } from 'react';

import { mergeState } from '../model/resolve.js';
import { readViewState, writeViewState } from '../model/state-store.js';
import type { UiValue } from '../model/types.js';

type Values = Record<string, UiValue>;

/**
 * Live values for a view's `@state`. The declared start values come from the document; what the person
 * changed is kept on top of them, and remembered under `storeKey` when there is one.
 */
export function useViewState(storeKey: string | null, initial: Values): [Values, (name: string, value: UiValue) => void] {
  const [overrides, setOverrides] = useState<Values>(() => (storeKey ? readViewState(storeKey) : {}));
  useEffect(() => {
    if (storeKey && Object.keys(overrides).length > 0) writeViewState(storeKey, overrides);
  }, [storeKey, overrides]);
  const state = useMemo(() => mergeState(initial, overrides), [initial, overrides]);
  const setValue = useCallback((name: string, value: UiValue) => {
    setOverrides((current) => ({ ...current, [name]: value }));
  }, []);
  return [state, setValue];
}
