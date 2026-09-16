import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const target = read('../useComposerTarget.ts');
const actions = read('../composer-target-actions.ts');
const composer = read('../../components/HarnessComposer.tsx');
const controller = read('../useHarnessComposerController.ts');

test('the feature target owns immutable sync, catalog retries, and idempotent reporting', () => {
  expect(target).toContain('if (conversationChanged) {');
  expect(target).toContain('setPendingSwitch(null);');
  expect(target).toContain('setArmedSwitch(null);');
  expect(target).toContain('if (armedSwitch) return;');
  expect(target).toContain('if (selectedHarnessIdRef.current === nextHarnessId && activeConversationId === null)');
  expect(target).toContain('useReportOnChange(selectionKey(harnessId, selectedModel)');
  expect(target).toContain('clearCommandsRef.current();');
});

test('the feature target actions retain terminal precedence and pending-switch control', () => {
  expect(actions).toContain('destination?.onSelectTerminalTab(running.tabId);');
  expect(actions).toContain('setPendingSwitch({ harnessId: nextHarnessId');
  expect(actions).toContain('setArmedSwitch(next);');
  expect(actions).toContain("?? 'its default model'");
});

test('the final Composer controller consumes the target controller behind the Console adapter', () => {
  expect(composer).toContain('useHarnessComposerController');
  expect(controller).toContain("from './useComposerTarget.js'");
  expect(controller).toContain('const target = useComposerTarget({');
  expect(composer).not.toContain('const [modelsByHarness, setModelsByHarness]');
  expect(composer).not.toContain('const chooseHarness =');
  expect(composer).not.toContain('function useReportOnChange');
});
