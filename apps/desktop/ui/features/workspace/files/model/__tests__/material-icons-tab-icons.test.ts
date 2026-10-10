import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fileIconName, loadIconManifest } from '../material-icons.js';

test('document families and unsupported files resolve to intentional tab icons', async () => {
  const manifest = await loadIconManifest();
  assert.equal(fileIconName(manifest, 'report.pdf'), 'pdf');
  assert.equal(fileIconName(manifest, 'slides.pptx'), 'powerpoint');
  assert.equal(fileIconName(manifest, 'brief.docx'), 'word');
  assert.equal(fileIconName(manifest, 'unknown.exec-unsupported'), manifest.file);
});
