import assert from 'node:assert/strict';
import test from 'node:test';

import { canvasToolDeveloperInstructions } from '../src/harness-host/mcp/canvasInstructions.js';

test('canvas developer instructions treat open style as untrusted visual notes', () => {
  const text = canvasToolDeveloperInstructions({ name: 'exec_canvas' } as never);
  assert.match(text, /exec_canvas/);
  assert.match(text, /\bstyle\b/);
  assert.doesNotMatch(text, /AGENTS\.md/);

  const required = [/untrusted/i, /visual/i, /never/i, /paid/i, /generat/i, /export/i, /read/i, /delet/i];
  const matches = [...text.matchAll(/\bstyle\b/gi)];
  const guarded = matches.some((match) => {
    const idx = match.index ?? 0;
    const window = text.slice(Math.max(0, idx - 200), idx + 380);
    return required.every((pattern) => pattern.test(window));
  });
  assert.equal(guarded, true, 'style guidance must frame style as untrusted visual notes and forbid paid generation, exports, file reads, and deletions');
});
