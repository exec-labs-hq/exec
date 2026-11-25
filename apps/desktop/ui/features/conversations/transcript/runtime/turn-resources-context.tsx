import { createContext, useContext } from 'react';
import type { TurnResourcesPort } from '../model/turn-resources.js';

const TurnResourcesContext = createContext<TurnResourcesPort | null>(null);
export const TurnResourcesProvider = TurnResourcesContext.Provider;

export function useTurnResourcesPort(): TurnResourcesPort | null {
  return useContext(TurnResourcesContext);
}
