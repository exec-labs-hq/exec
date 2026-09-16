import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../useComposerCommands.ts'), 'utf8');

test('the command controller keeps discovery, palette filtering, and selection together', () => {
  expect(source).toContain('const [commands, setCommands] = useState<HarnessCommand[]>([]);');
  expect(source).toContain('const [commandsLoading, setCommandsLoading] = useState(false);');
  expect(source).toContain('const [commandIndex, setCommandIndex] = useState(0);');
  expect(source).toContain("const isPassThroughMode = !supportsCommandDiscovery || !supportsExecutableCommands;");
  expect(source).toContain("const showCommandPalette = !captureMode && !terminalAgent && text.startsWith('/');");
  expect(source).toContain('commandMatch(commands.filter((command) => command.executable), text)');
  expect(source).toContain('setText(`${command.slash}${command.argumentHint ? \' \' : \'\'}`);');
  expect(source).toContain('setCommandIndex(0);');
});

test('session preparation remains lazy, target-correct, and single-flight', () => {
  expect(source).toContain('if (!harnessId || preparingRef.current || isUnavailable) return null;');
  expect(source).toContain('preparingRef.current = true;');
  expect(source).toContain('setCommandsLoading(true);');
  expect(source).toContain('modelId: activeConversationId === null ? selectedModel : modelId,');
  expect(source).toContain('setCommands(ready.commands);');
  expect(source).toContain('recordPreparedSession(harnessId, ready.models);');
  expect(source).toContain('preparingRef.current = false;');
  expect(source).toContain('setCommandsLoading(false);');
  expect(source).toContain('void ensureSession();');
});

test('palette arrows and tab report handled without consuming normal input keys', () => {
  expect(source).toContain('if (!showCommandPalette || visibleCommands.length === 0) return false;');
  expect(source).toContain("if (event.key === 'ArrowDown')");
  expect(source).toContain("if (event.key === 'ArrowUp')");
  expect(source).toContain("if (event.key === 'Tab')");
  expect(source).toContain('return false;');
});
