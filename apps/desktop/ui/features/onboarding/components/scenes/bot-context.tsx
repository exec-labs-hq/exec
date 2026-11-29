import { createContext, useContext } from 'react';

/** The bot made during onboarding, as the pictures show it. Null until the person has made one. */
export interface SceneBot {
  name: string;
  appearance: string;
  /** The coding agent it runs on, for the agent mark in the voice dock. */
  harnessId: string | null;
  harnessName: string | null;
}

const SceneBotContext = createContext<SceneBot | null>(null);

export const SceneBotProvider = SceneBotContext.Provider;
export const useSceneBot = (): SceneBot | null => useContext(SceneBotContext);
