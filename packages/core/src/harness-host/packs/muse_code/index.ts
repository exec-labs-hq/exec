/** Muse Code CLI ACP pack public surface. */

export { MUSE_CODE_ACP_DIALECT, MUSE_CODE_TRANSCRIPT, MuseCodeAdapter } from './adapter.js';
export { MUSE_CODE_CAPABILITIES } from './capabilities.js';
export {
  museNeedsContributorModeOff,
  readMuseLocalState,
  resolveMuseChildEnv,
  resolveMusePromptRetryArgs,
} from './museState.js';
export { MUSE_CODE_ACP_COMMAND, MUSE_CODE_ADAPTER_VERSION, MUSE_CODE_HARNESS_ID } from './protocol.js';
export { detectMuseCode, museCodeConfigurationTargets, type MuseCodeDetection } from './settings.js';
