import { createContext, useContext } from 'react';
import type { TurnArtifactsPort } from '../model/turn-artifacts.js';

const TurnArtifactsContext = createContext<TurnArtifactsPort | null>(null);

/** Supplied once by the app around the conversation views; the transcript only reads it. */
export const TurnArtifactsProvider = TurnArtifactsContext.Provider;

export function useTurnArtifactsPort(): TurnArtifactsPort | null {
  return useContext(TurnArtifactsContext);
}
