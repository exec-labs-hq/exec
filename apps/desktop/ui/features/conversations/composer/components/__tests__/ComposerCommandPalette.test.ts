import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const palette = read('../ComposerCommandPalette.tsx');
const composer = read('../HarnessComposer.tsx');
const commands = read('../../hooks/useComposerCommands.ts');
const controller = read('../../hooks/useHarnessComposerController.ts');

test('the final command palette retains every display branch and the result cap', () => {
  expect(palette).toContain('Type your command and press Enter');
  expect(palette).toContain("{harnessName ?? 'The agent'} will interpret it directly.");
  expect(palette).toContain('commandsLoading ?');
  expect(palette).toContain('<PickerMenuSkeleton count={3} />');
  expect(palette).toContain('commands.length === 0');
  expect(palette).toContain('visibleCommands.slice(0, 12)');
  expect(palette).toContain('No matching commands');
});

test('the final command palette retains keyboard-selected ARIA and pointer behavior', () => {
  expect(palette).toContain('role="listbox" aria-label="Commands"');
  expect(palette).toContain('role="option"');
  expect(palette).toContain('aria-selected={index === commandIndex}');
  expect(palette).toContain('onMouseDown={(event) => event.preventDefault()}');
  expect(palette).toContain('onMouseEnter={() => onCommandIndexChange(index)}');
  expect(palette).toContain('onClick={() => onSelectCommand(command)}');
  expect(palette).toContain("index === commandIndex ? 'bg-muted' : 'hover:bg-muted'");
});

test('the final command controller owns command state and palette navigation', () => {
  expect(composer).toContain("from './ComposerCommandPalette.js'");
  expect(composer).toContain('<ComposerCommandPalette {...controller.commandPalette} />');
  expect(controller).toContain("from './useComposerCommands.js'");
  expect(controller).toContain('if (commands.handleCommandKeyDown(event)) return;');
  expect(commands).toContain('const [commandIndex, setCommandIndex] = useState(0);');
  expect(commands).toContain('const selectCommand = (command: HarnessCommand): void => {');
  expect(commands).toContain("if (event.key === 'ArrowDown')");
  expect(commands).toContain("if (event.key === 'ArrowUp')");
  expect(commands).toContain("if (event.key === 'Tab')");
  expect(commands).toContain('if (selected) selectCommand(selected);');
  expect(composer).not.toContain('visibleCommands.slice(0, 12).map');
});
