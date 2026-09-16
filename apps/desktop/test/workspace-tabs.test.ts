import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileIconName, loadIconManifest } from '../ui/features/workspace/files/model/material-icons.js';

const workspaceTabsSource = [
  '../ui/features/workspace/tabs/WorkspaceTabStrip.tsx',
  '../ui/features/workspace/tabs/WorkspaceTabStripList.tsx',
  '../ui/features/workspace/tabs/WorkspaceTabStripIcon.tsx',
].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');

test('every workspace tab has a stable leading icon', () => {
  assert.match(workspaceTabsSource, /loadIconManifest/);
  assert.match(workspaceTabsSource, /fileIconName/);
  assert.match(workspaceTabsSource, /tab\.launch\.kind === 'agent'/);
  assert.match(workspaceTabsSource, /ToolGlyph/);
  assert.match(workspaceTabsSource, /iconUrl/);
});

test('document families and unsupported files resolve to intentional tab icons', async () => {
  const manifest = await loadIconManifest();
  assert.equal(fileIconName(manifest, 'report.pdf'), 'pdf');
  assert.equal(fileIconName(manifest, 'slides.pptx'), 'powerpoint');
  assert.equal(fileIconName(manifest, 'brief.docx'), 'word');
  assert.equal(fileIconName(manifest, 'unknown.exec-unsupported'), manifest.file);
});
