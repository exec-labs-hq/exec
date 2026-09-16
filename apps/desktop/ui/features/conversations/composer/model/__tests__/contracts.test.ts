import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const contracts = read('../contracts.ts');
const composer = read('../../components/HarnessComposer.tsx');
const selectorRow = read('../../components/ComposerSelectorRow.tsx');
const repositoryPicker = read('../../components/ComposerRepositoryPicker.tsx');

test('the final model owns the Composer public and Home work-mode contracts', () => {
  expect(contracts).toContain('export interface RepositoryOption');
  expect(contracts).toContain("export type HomeWorkMode = 'plan' | 'free-flow' | 'loop';");
  expect(contracts).toContain('export const WORK_MODES = [');
  expect(contracts).toContain('satisfies ReadonlyArray<ModeToggleItem<HomeWorkMode>>');
  expect(contracts).toContain('export interface HarnessComposerProps');
  expect(contracts).toContain('onEnsureSession: (request: SessionTargetRequest) => Promise<SessionReadyResult>;');
  expect(contracts).toContain('onSubmitToTerminalAgent?: (agent: TerminalPromptAgent, text: string) => Promise<void>;');
});

test('final presentation consumers use the one contract owner', () => {
  expect(composer).toContain("from '../model/contracts.js'");
  expect(composer).not.toContain('interface HarnessComposerProps');
  expect(selectorRow).toContain("import type { HomeWorkMode, RepositoryOption } from '../model/contracts.js'");
  expect(repositoryPicker).toContain("import type { RepositoryOption } from '../model/contracts.js'");
});
