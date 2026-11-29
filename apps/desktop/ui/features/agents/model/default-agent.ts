/**
 * The default managed coding agent Exec selects for unbound drafts and worker roles when no
 * explicit choice or prior conversation binding applies. Re-exported from the harness entity
 * layer so lower layers never import upward from `features/`.
 */
export { DEFAULT_AGENT_ID } from '../../../entities/harness/model/selection.js';
