import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listTemplates, renderTemplateGuide } from '../../src/index.js';

const GUIDE = fileURLToPath(
  new URL('../../../../apps/desktop/src-tauri/crates/exec-domain/src/orchestration/skills/video_guide/templates.md', import.meta.url),
);

test('the agent skill page is the generated guide (run `npm run build:guide` after changing a template)', () => {
  assert.equal(readFileSync(GUIDE, 'utf8'), renderTemplateGuide());
});

test('the guide names every template once, has no em dash and stays a short page', () => {
  const guide = renderTemplateGuide();
  for (const t of listTemplates()) assert.equal(guide.split(`(\`${t.id}\``).length - 1, 1, t.id);
  assert.equal(guide.includes('\u2014'), false);
  assert.ok(guide.split('\n').length < 120);
});
