import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const directory = dirname(fileURLToPath(import.meta.url));
const source = (path: string): string => readFileSync(resolve(directory, path), 'utf8');

test('MemoryPage is feature-owned and reaches native memory only through typed platform clients', () => {
  const page = source('../screens/MemoryPage.tsx');
  const runtime = source('../hooks/useMemoryRuntime.ts');
  const eventHook = source('../hooks/useMemoryEvent.ts');
  const api = source('../api.ts');

  expect(page).toContain('useMemoryRuntime');
  expect(runtime).not.toContain('components/hooks');
  expect(runtime).toContain('useMemoryEvent');
  expect(eventHook).toContain("from '../../../platform/tauri/events.js'");
  expect(eventHook).toContain('if (disposed) unsubscribe()');
  expect(api).toContain("from '../../platform/tauri/memory.js'");
  expect(api).toContain("from '../../platform/tauri/app.js'");
});
