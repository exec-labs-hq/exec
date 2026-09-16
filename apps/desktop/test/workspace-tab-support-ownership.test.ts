import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

test('Workspace tab support is final-owned', () => {
  const iconCatalog = read('features/workspace/files/model/material-icons.ts');
  const contextMenu = read('features/workspace/tabs/context-menu/WorkspaceTabContextMenu.tsx');
  const tabSources = [
    read('features/workspace/tabs/WorkspaceTabStrip.tsx'),
    read('features/workspace/tabs/WorkspaceTabStripIcon.tsx'),
    read('features/workspace/tabs/WorkspaceTabStripList.tsx'),
    read('features/workspace/tabs/WorkspaceTabStripMenus.tsx'),
  ];

  assert.match(iconCatalog, /material-icon-theme\/dist\/material-icons\.json/);
  assert.match(iconCatalog, /export function loadIconManifest/);
  assert.match(contextMenu, /ariaLabel=\{`Actions for \$\{tab\.title\}`\}/);
  assert.match(contextMenu, /label="Move Tab to Split Right"/);
  assert.match(contextMenu, /label=\{tab\.pinned \? 'Unpin Tab' : 'Pin Tab'\}/);
  assert.match(contextMenu, /label="Change Title"/);
  assert.match(contextMenu, /window\.requestAnimationFrame\(\(\) => trigger\(\)\?\.focus\(\)\)/);
  for (const source of [...tabSources, contextMenu]) {
    assert.doesNotMatch(source, /console\/(?:material-icons|WorkspaceTabContextMenu)/);
  }
});
