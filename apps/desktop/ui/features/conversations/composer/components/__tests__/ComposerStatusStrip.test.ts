import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const strip = read('../ComposerStatusStrip.tsx');
const composer = read('../HarnessComposer.tsx');
const panel = read('../../../../../components/ComposerStatusPanel.tsx');

test('the final status strip preserves error recovery and switch choices', () => {
  expect(strip).toContain('title={sendError.title ?? "Couldn’t send that message"}');
  expect(strip).toContain('onDismiss={onDismissError}');
  expect(strip).toContain('onClick={() => void onRetry(sendError.text)}');
  expect(strip).toContain('Start a new chat with {pendingSwitch.label}?');
  expect(strip).toContain('onClick={onContinueThisChat}');
  expect(strip).toContain('onClick={() => onConfirmSwitch(pendingSwitch)}');
  expect(strip).toContain('Next message starts a new chat with');
  expect(strip).toContain('onClick={onKeepThisChat}');
});

test('the final status strip retains its accessible Home and Docked layout contract', () => {
  expect(strip).toContain("role={pendingSwitch ? 'group' : 'status'}");
  expect(strip).toContain("label={pendingSwitch ? 'Switch agent or model' : undefined}");
  expect(panel).toContain("aria-live={role === 'status' ? 'polite' : undefined}");
  expect(panel).toContain("layout === 'home' ? 'mx-4' : layout === 'docked' ? 'mx-3' : ''");
});

test('HarnessComposer supplies state and actions without retaining strip markup', () => {
  expect(composer).toContain("from './ComposerStatusStrip.js'");
  expect(composer).toContain('<ComposerStatusStrip');
  expect(composer).not.toContain('const stripAction =');
  expect(composer).not.toContain('title="Couldn&rsquo;t send that message"');
});
