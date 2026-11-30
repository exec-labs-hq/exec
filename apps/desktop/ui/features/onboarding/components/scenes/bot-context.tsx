import { createContext, useContext } from 'react';

import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { PersonalAppearanceId } from '../../../../entities/harness/model/personal-appearance.js';

/** The bot made during onboarding, as the pictures show it. Null until the person has made one. */
export interface SceneBot {
  name: string;
  appearance: PersonalAppearanceId;
  /** The coding agent it runs on, for the agent mark in the voice dock. */
  harnessId: string | null;
  harnessName: string | null;
  model: HarnessModel | null;
}

const SceneBotContext = createContext<SceneBot | null>(null);

export const SceneBotProvider = SceneBotContext.Provider;
export const useSceneBot = (): SceneBot | null => useContext(SceneBotContext);
