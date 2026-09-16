import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const row = read('../ComposerSelectorRow.tsx');
const repository = read('../ComposerRepositoryPicker.tsx');
const context = read('../ComposerContextChips.tsx');
const composer = read('../HarnessComposer.tsx');
const controller = read('../../hooks/useHarnessComposerController.ts');
const presentation = read('../../hooks/useComposerPresentationState.ts');

test('the final selector row retains ordering and Home or Docked layout classes', () => {
  expect(row).toContain("layout === 'home' ? 'flex-wrap py-1' : 'h-9 border-b border-border/70 px-3'");
  expect(row.indexOf('<ComposerRepositoryPicker')).toBeLessThan(row.indexOf('<HarnessModelPicker'));
  expect(row.indexOf('<HarnessModelPicker')).toBeLessThan(row.indexOf('<PromptDestinationPicker'));
  expect(row.indexOf('<PromptDestinationPicker')).toBeLessThan(row.indexOf('<ComposerContextChips'));
  expect(row.indexOf('<ComposerContextChips')).toBeLessThan(row.indexOf('<ModeToggle\n'));
});

test('the final Project picker retains searchable options and clear behavior', () => {
  expect(repository).toContain('aria-label="Choose Project"');
  expect(repository).toContain('placeholder="Search Projects"');
  expect(repository).toContain('onRepositoryChange?.(repository.id);');
  expect(repository).toContain('onRepositoryChange?.(null);');
  expect(repository).toContain("onSearchChange('');");
  expect(repository).toContain('Do not use a Project');
});

test('the final context chips retain individual and grouped removal controls', () => {
  expect(context).toContain('aria-label={`Remove ${contextItems[0].detail}`}');
  expect(context).toContain('onRemoveContextItem?.(contextItems[0]!.id)');
  expect(context).toContain('aria-label="Remove attached findings"');
  expect(context).toContain('onContextCleared?.()');
});

test('the final controller owns selector state and Console delegates its presentation leaf', () => {
  expect(composer).toContain("from './ComposerSelectorRow.js'");
  expect(composer).toContain('<ComposerSelectorRow {...controller.selector} />');
  expect(controller).toContain('onPickerChange: presentation.setPicker');
  expect(controller).toContain('onRepositorySearchChange: presentation.setRepositorySearch');
  expect(presentation).toContain("const [repositorySearch, setRepositorySearch] = useState('');");
  expect(presentation).toContain("const [picker, setPicker] = useState<ComposerPicker>(null);");
  expect(composer).not.toContain('aria-label="Choose Project"');
  expect(composer).not.toContain('aria-label="Remove attached findings"');
});
