import { createContext, useContext } from 'react';

import type { UiValue } from '@exec-core/exec-ui';

/** How a rendered element writes back to the view's state. Elements never hold state of their own. */
export type SetViewValue = (name: string, value: UiValue) => void;

export const SetViewValueContext = createContext<SetViewValue>(() => {});

export const useSetViewValue = (): SetViewValue => useContext(SetViewValueContext);
