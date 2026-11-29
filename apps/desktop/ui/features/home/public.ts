export { HomePage, type HomePageProps } from './screens/HomePage.js';
export { HomeComposer, type HomeComposerProps } from './components/HomeComposer.js';
export { LocalHostSelector, type LocalHostSelectorProps } from './components/LocalHostSelector.js';
export { useHomeDraft } from './hooks/useHomeDraft.js';
export { useHomeEntryFlow } from './hooks/useHomeEntryFlow.js';
export { latestBot, resolveHomeDestination, type HomeDestination } from './model/home-destination.js';
export { HomeDestinationNotice } from './components/HomeDestinationNotice.js';
export type {
  HomeAgentSelection,
  HomeEntryFlowResult,
  HomeLoopDraft,
  UseHomeEntryFlowOptions,
} from './hooks/useHomeEntryFlow.js';
export type { HomeDraft } from './hooks/useHomeDraft.js';
export type { HomeWorkMode } from '../conversations/composer/model/contracts.js';
export { ParticleExecWordmark, type ParticleExecWordmarkProps } from '../../components/brand/ParticleExecWordmark.js';
export { HomeBots, type HomeBotsProps } from './components/HomeBots.js';
export {
  filterRepositoriesByHost,
  getSharedHomeHostId,
  resetSharedHomeHostId,
  resolveSelectedRepositoryForHost,
  setSharedHomeHostId,
  useSharedHomeHostId,
} from './model/home-host-selection.js';
