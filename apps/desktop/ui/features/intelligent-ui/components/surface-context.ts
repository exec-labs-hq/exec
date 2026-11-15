import { createContext, useContext } from 'react';

/** True inside a card, which already frames its contents. A chart there draws no second frame of its own. */
export const InCardContext = createContext(false);

export const useInCard = (): boolean => useContext(InCardContext);
