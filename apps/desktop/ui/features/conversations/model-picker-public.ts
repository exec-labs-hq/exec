/**
 * Narrow contract for the call pill, which has a window of its own and cannot mount the prompt box,
 * but must offer the same agent, model and effort choices. These are the prompt box's own panels and
 * trigger content, so the two draw the same thing. Where a panel sits, and what a pick does, is the caller's.
 */
export { EffortGlyph } from './composer/components/EffortGlyph.js';
export { EffortPanel } from './composer/components/EffortPanel.js';
export { HarnessPickerPanel, ModelPickerPanel } from './composer/components/HarnessModelPickerMenus.js';
export { ModelTriggerContent } from './composer/components/ModelTriggerContent.js';
