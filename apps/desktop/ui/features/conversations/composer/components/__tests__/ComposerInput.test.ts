import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const input = read('../ComposerInput.tsx');
const composer = read('../HarnessComposer.tsx');
const commands = read('../../hooks/useComposerCommands.ts');
const controller = read('../../hooks/useHarnessComposerController.ts');

test('the final input preserves prompt placeholders and Home or Docked gutters', () => {
  expect(input).toContain('Message ${terminalAgentName}');
  expect(input).toContain('Message ${terminalDestinationTitle}');
  expect(input).toContain('Ask ${harnessName}, or type / for commands');
  expect(input).toContain('Choose an agent to start');
  expect(input).toContain("controlsExpanded ? 'pl-0 pr-12' : 'px-0'");
  expect(input).toContain("controlsExpanded ? 'pl-4 pr-12' : 'px-4'");
  expect(input).toContain("controlsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'");
});

test('the final input preserves Voice, Cancel, and Send control behavior', () => {
  expect(input).toContain('<Tooltip content="Switch to voice" hasHoverIndication={false}>');
  expect(input).toContain('isWorking && (activeConversationId || onStopDocument) && !hasTerminalDestination');
  expect(input).toContain("aria-label={isStopping ? 'Stopping task' : 'Cancel running task'}");
  expect(input).toContain('disabled={isStopping}');
  expect(input).toContain("submitting || preparing ? 'Sending task' : 'Send task'");
  expect(input).toContain('disabled={disabled || !hasPrompt}');
  expect(input).toContain('<LoadingIndicator label="Sending task" visuallyHidden />');
});

test('HarnessComposer retains keyboard state transitions while delegating input presentation', () => {
  expect(composer).toContain("from './ComposerInput.js'");
  expect(composer).toContain('<ComposerInput {...controller.input} />');
  expect(controller).toContain('if (commands.handleCommandKeyDown(event)) return;');
  expect(commands).toContain("if (event.key === 'ArrowDown')");
  expect(commands).toContain("if (event.key === 'ArrowUp')");
  expect(commands).toContain("if (event.key === 'Tab')");
  expect(controller).toContain("if (event.key === 'Escape' && commands.showCommandPalette)");
  expect(controller).toContain("if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing)");
  expect(composer).not.toContain('<textarea');
  expect(composer).not.toContain('aria-label="Cancel running task"');
});
