import { createSessionOpeningObservationForQa } from './session-opening-observation-for-qa.js';
import type { SessionOpeningStages } from '../model/session-opening.js';

declare const __EXEC_CANVAS_PERFORMANCE_QA__: boolean;
const enabled = typeof __EXEC_CANVAS_PERFORMANCE_QA__ !== 'undefined' && __EXEC_CANVAS_PERFORMANCE_QA__;
const inert = { begin: () => null, clear: () => {}, get: (): SessionOpeningStages | null => null };

/** The bundle constant removes clocks and stage labels from ordinary shipped code. */
export const createSessionOpeningObservation = enabled ? createSessionOpeningObservationForQa : () => inert;
