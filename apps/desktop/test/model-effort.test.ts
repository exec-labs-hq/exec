import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import type { HarnessModel } from '../../../packages/core/src/harness-host/protocol.js';
import {
  defaultModelEffort,
  modelEffortLabel,
  modelEfforts,
  nextModelEffort,
  resolveModelEffort,
  stepModelEffort,
} from '../ui/features/conversations/composer/model/model-effort.js';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const pickerSource = read('../ui/features/conversations/composer/components/HarnessModelPicker.tsx');
const pickerModelSource = read('../ui/features/conversations/composer/model/harness-model-picker.ts');
const selectorSource = read('../ui/features/conversations/composer/components/ModelEffortSelector.tsx');
const meterSource = read('../ui/features/conversations/composer/components/EffortMeter.tsx');
const storeSource = read('../ui/features/conversations/composer/runtime/useModelEffort.ts');
const composerSource = read('../ui/features/conversations/composer/components/HarnessComposer.tsx');
const composerSelectorRowSource = read('../ui/features/conversations/composer/components/ComposerSelectorRow.tsx');
const composerSubmissionSource = read('../ui/features/conversations/composer/hooks/useComposerSubmission.ts');
const composerSelectionSource = read('../ui/features/conversations/composer/model/selection.ts');
const composerTargetSource = read('../ui/features/conversations/composer/hooks/useComposerTarget.ts');
const composerTargetActionsSource = read('../ui/features/conversations/composer/hooks/composer-target-actions.ts');
const planComposerSource = read('../ui/features/goals/editor/composer/components/PlanComposerSelectorRow.tsx');
const workspaceSubmitSource = read('../ui/features/conversations/workspace/useSubmitHarnessText.ts');
const destinationSource = read('../ui/features/conversations/composer/model/prompt-destination.ts');
const destinationHookSource = read('../ui/features/conversations/composer/hooks/usePromptDestination.ts');
const codexAdapterSource = read('../../../packages/core/src/harness-host/packs/codex/adapter.ts');
const codexProtocolSource = read('../../../packages/core/src/harness-host/packs/codex/protocol.ts');
const hostSource = read('../../../packages/core/src/harness-host/host.ts');
const runtimeSupportSource = read('../src-tauri/crates/exec-domain/src/harness_host/runtime/support.rs');
const sessionPrepareSource = read(
  '../src-tauri/crates/exec-domain/src/harness_host/runtime/operations/session_prepare.rs',
);
const harnessSessionSource = read('../ui/platform/tauri/harness/sessions.ts');

const model = (id: string, efforts: string[], defaultEffort?: string): HarnessModel => ({
  id,
  displayName: id,
  isDefault: false,
  ...(efforts.length > 0 ? { efforts: efforts.map((effort) => ({ id: effort })) } : {}),
  ...(defaultEffort ? { defaultEffort } : {}),
});

// Ladders observed from `codex app-server` `model/list` on codex-cli 0.153.4.
const SOL = model('gpt-5.6-sol', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], 'low');
const LUNA = model('gpt-5.6-luna', ['low', 'medium', 'high', 'xhigh', 'max'], 'medium');
const PLAIN = model('some-model', []);

test('a ladder is whatever the harness reported, however long that is', () => {
  assert.equal(modelEfforts(SOL).length, 6);
  assert.equal(modelEfforts(LUNA).length, 5);
  // Absent is not empty-by-guess: a harness that reports no rungs has no dial,
  // and nothing is inferred from the model id.
  assert.deepEqual(modelEfforts(PLAIN), []);
  assert.deepEqual(modelEfforts(null), []);
});

test('a rung shipped after this build still reads as a word', () => {
  assert.equal(modelEffortLabel('xhigh'), 'Extra high');
  assert.equal(modelEffortLabel('ultra'), 'Ultra');
  assert.equal(modelEffortLabel('beyond-ultra'), 'Beyond ultra');
});

test("a ladder opens on the harness's own default, not on a rung Exec preferred", () => {
  // `gpt-6-astra` really does default to `low`. Opening on `medium` would both
  // misreport the model and, now that the choice is sent, silently pay for a
  // rung nobody asked for.
  assert.equal(defaultModelEffort(SOL), 'low');
  assert.equal(defaultModelEffort(LUNA), 'medium');
  // Only where a harness declares nothing does Exec choose, and it prefers the
  // rung every vendor ships as its own default.
  assert.equal(defaultModelEffort(model('m', ['low', 'medium', 'high'])), 'medium');
  assert.equal(defaultModelEffort(model('m', ['fast', 'slow'])), 'fast');
  assert.equal(defaultModelEffort(PLAIN), null);
});

test('clicking climbs one rung and wraps, so the whole ladder is reachable', () => {
  const rungs = modelEfforts(SOL);
  assert.equal(nextModelEffort(rungs, 'high'), 'xhigh');
  assert.equal(nextModelEffort(rungs, 'max'), 'ultra');
  assert.equal(nextModelEffort(rungs, 'ultra'), 'low');
});

test('an arrow key is a direction, so it stops at the ends instead of wrapping', () => {
  const rungs = modelEfforts(SOL);
  assert.equal(stepModelEffort(rungs, 'ultra', 1), 'ultra');
  assert.equal(stepModelEffort(rungs, 'low', -1), 'low');
  assert.equal(stepModelEffort(rungs, 'xhigh', 1), 'max');
});

test('effort is remembered per model and never carried onto a model that lacks the rung', () => {
  const chosen = { 'gpt-5.6-sol': 'ultra' };
  assert.equal(resolveModelEffort(chosen, SOL).effort, 'ultra');
  // A model that has never been touched opens on its own default.
  assert.equal(resolveModelEffort(chosen, LUNA).effort, 'medium');
  // `ultra` is not on Luna's ladder, so it is not a rung there.
  assert.equal(resolveModelEffort({ 'gpt-5.6-luna': 'ultra' }, LUNA).effort, 'medium');
  assert.equal(resolveModelEffort(chosen, PLAIN).effort, null);
});

test('the effort selector draws one thick pill slider with a drifting halftone fill', () => {
  // The generic Astryx Slider is gone: this is a bespoke thick pill whose fill
  // carries the Perplexity-style dot texture and whose handle snaps to a rung.
  assert.doesNotMatch(selectorSource, /@astryxdesign\/core\/Slider/);
  assert.match(selectorSource, /import \{ EffortMeter \} from '\.\/EffortMeter\.js'/);
  assert.match(selectorSource, /<EffortMeter/);
  assert.match(selectorSource, /onSelect=\{selectStepByIndex\}/);
  assert.match(selectorSource, /onOpenModels/);
  assert.match(selectorSource, /rounded-card/);
  assert.match(selectorSource, /shadow-floating/);
  // One slider, snapping to the reported ladder, with the spent-effort fill and
  // its drifting dot halftone both keyed off the shared motion classes.
  assert.match(meterSource, /role="slider"/);
  assert.match(meterSource, /indexFromPointer/);
  assert.match(meterSource, /effort-fill/);
  assert.match(meterSource, /effort-dots/);
  // Each step up jolts: a sheen sweep and a handle pop, gated to raises only.
  assert.match(meterSource, /const increasing = clamped > prevIndexRef\.current;/);
  assert.match(meterSource, /increasing && \(/);
  assert.match(meterSource, /effort-surge/);
  assert.match(meterSource, /increasing \? 'effort-handle-pop'/);
});

test('every prompt box shows one effort for one model, with no per-composer copy', () => {
  assert.match(composerSelectorRowSource, /<HarnessModelPicker/);
  assert.match(planComposerSource, /<HarnessModelPicker/);
  assert.doesNotMatch(planComposerSource, /ModelEffortSelector/);
  assert.match(pickerSource, /useModelEffort\(\s*modelSelectionAvailable \? selectedModel : null,\s*\);/);
  assert.match(storeSource, /window\.localStorage\.setItem\(STORAGE_KEY/);
  assert.match(storeSource, /useSyncExternalStore\(subscribe/);
});

test('the ladder is read from the coding agent, never inferred from a model name', () => {
  // Verified against the vendor's own generated schema:
  // `codex app-server generate-json-schema` -> v2/ModelListResponse.json.
  assert.match(codexProtocolSource, /supportedReasoningEfforts\?: CodexReasoningEffortOption\[\];/);
  assert.match(codexProtocolSource, /defaultReasoningEffort\?: string;/);
  assert.match(codexAdapterSource, /const efforts = \(model\.supportedReasoningEfforts \?\? \[\]\)/);
  // A default that is not on the ladder would strand the control in a state it
  // cannot return to.
  assert.match(codexAdapterSource, /efforts\.some\(\(effort\) => effort\.id === model\.defaultReasoningEffort\)/);
});

test('the chosen effort actually reaches the coding agent, unchanged', () => {
  // `TurnStartParams.effort`: "Override the reasoning effort for this turn and
  // subsequent turns." Per turn, so raising the meter affects the next message.
  assert.match(codexAdapterSource, /\.\.\.\(context\?\.effort \? \{ effort: context\.effort \} : \{\}\),/);
  assert.match(hostSource, /\.\.\.\(request\.effort \? \{ effort: request\.effort \} : \{\}\),/);
  assert.match(composerSubmissionSource, /onSubmitText\(pathAttachmentText, pastedText, displayText, ready, selectedEffort\)/);
  assert.match(workspaceSubmitSource, /sendHarnessText\(ready\.binding\.sessionId, text, pastedText, displayText, undefined, effort\)/);
  assert.match(harnessSessionSource, /effort: effort \?\? null,/);
  // Bounded but never enumerated: an allowlist here would reject a rung the
  // vendor genuinely offers.
  assert.match(runtimeSupportSource, /fn validate_effort\(effort: Option<&str>\) -> Result<\(\), ServiceError>/);
  assert.match(runtimeSupportSource, /value\.is_empty\(\) \|\| value\.len\(\) > 64/);
  assert.match(sessionPrepareSource, /validate_effort\(effort\.as_deref\(\)\)\?;/);
});

test('a prompt box opens on a real agent and a real model, never on a blank', () => {
  assert.match(pickerSource, /const effectiveModelId = modelId\s*\?\? models\.find\(\(model\) => model\.isDefault\)\?\.id\s*\?\? models\[0\]\?\.id/);
  assert.match(composerTargetSource, /const selectedModel = modelId\s*\?\? models\.find\(\(model\) => model\.isDefault\)\?\.id\s*\?\? models\[0\]\?\.id/);
  // Home has no worktree to read a catalog in, so it falls back to what was
  // last actually used rather than to nothing.
  assert.match(composerTargetSource, /rememberLastChatAgent\(forHarnessId, selectedModel\);/);
  assert.match(composerTargetSource, /lastUsedHarnessId: lastUsed\?\.harnessId \?\? null,/);
  assert.match(composerTargetSource, /lastUsed\?\.harnessId === harnessId \? lastUsed\.modelId : null/);
  assert.match(composerSelectionSource, /if \(available\(lastUsedHarnessId\)\) return lastUsedHarnessId;/);
});

test('choosing a Terminal agent as the destination renames the agent selector beside it', () => {
  assert.match(composerTargetSource, /const aimedTerminalAgent: TerminalPromptAgent \| null = terminalAgent\s*\?\? \(terminalDestination/);
  assert.match(composerSelectorRowSource, /terminalAgent=\{aimedTerminalAgent\}/);
  assert.match(pickerModelSource, /terminalAgent\?: TerminalPromptAgent \| null;/);
  assert.doesNotMatch(pickerModelSource, /terminalAgentId/);
  assert.match(destinationSource, /agentId: string \| null;/);
  assert.match(destinationHookSource, /agentId: tab\.launch\.kind === 'agent' \? tab\.launch\.agentId : null,/);
});

test('aiming at a running Terminal agent brings its terminal to the front', () => {
  assert.match(
    destinationHookSource,
    /onSelectTerminalTab: \(tabId\) => \{[\s\S]*if \(!centreWorkspaceTabs\.some\(\(tab\) => tab\?\.id === tabId\)\) \{\s*tabNavigation\.activateWorkspaceTab\(tabId\);/,
  );
  assert.match(
    composerTargetActionsSource,
    /const running = destination\?\.terminalTabs\.find\(\(terminal\) => terminal\.agentId === agent\.id\);/,
  );
  assert.match(composerTargetActionsSource, /destination\?\.onSelectTerminalTab\(running\.tabId\);/);
  assert.match(destinationHookSource, /&& tab\.launch\.kind !== 'shell'/);
});
