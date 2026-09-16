import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const directory = dirname(fileURLToPath(import.meta.url));
const modelSource = readFileSync(resolve(directory, '../prompt.ts'), 'utf8');
const publicPortSource = readFileSync(resolve(directory, '../../public.ts'), 'utf8');

test('terminal prompt contracts remain feature-owned', () => {
  expect(publicPortSource).toContain("from './model/prompt.js'");
  for (const member of [
    'MAX_LAUNCH_PROMPT_LENGTH',
    'TERMINAL_SUBMIT_KEY',
    'launchPromptDeliverable',
    'terminalPromptKeystrokes',
    'findTerminalAgentTab',
    'terminalPromptSlotId',
  ]) {
    expect(modelSource).toContain(member);
  }
});
