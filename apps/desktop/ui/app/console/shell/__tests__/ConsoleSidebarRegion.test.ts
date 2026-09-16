import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../ConsoleSidebarRegion.tsx'), 'utf8');

test('the shell region delegates the rail without taking over Sidebar state', () => {
  expect(source).toContain("import { SidebarHost as Sidebar } from '../../../features/navigation/public.js';");
  expect(source).toContain('<Sidebar {...sidebar} />');
  expect(source).not.toMatch(/useState|useEffect/);
});
