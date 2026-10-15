import { createContext, useCallback, useContext, useState, type Dispatch, type SetStateAction } from 'react';

export interface ToolDisclosureRequest {
  readonly expanded: boolean;
}

export const ToolDisclosureContext = createContext<ToolDisclosureRequest | null>(null);

/** A bulk request sets the initial view; each disclosure can still be changed independently. */
export function useToolDisclosure(initialOpen: boolean): readonly [boolean, Dispatch<SetStateAction<boolean>>] {
  const request = useContext(ToolDisclosureContext);
  const [local, setLocal] = useState(() => ({ request, open: request?.expanded ?? initialOpen }));
  const open = request !== null && local.request !== request ? request.expanded : local.open;
  const setOpen = useCallback<Dispatch<SetStateAction<boolean>>>((next) => {
    setLocal((current) => {
      const previous = request !== null && current.request !== request ? request.expanded : current.open;
      return { request, open: typeof next === 'function' ? next(previous) : next };
    });
  }, [request]);
  return [open, setOpen];
}
