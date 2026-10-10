import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { ToolCallRow } from '../ToolCallRow.js';

const payload: HarnessContentBlock = {
  id: 'result',
  blockKey: 'result',
  ordinal: 0,
  contentModelVersion: 1,
  semanticType: 'tool.output',
  relation: 'result',
  label: null,
  mediaType: 'text/plain',
  revision: 1,
  storage: { kind: 'inline_text', text: 'done' },
  metadata: null,
  complete: true,
  contentSha256: null,
  byteCount: 4,
};

const inputPayload: HarnessContentBlock = {
  ...payload,
  id: 'input',
  blockKey: 'input',
  ordinal: 0,
  semanticType: 'tool.input',
  relation: 'input',
  storage: { kind: 'inline_text', text: '{\n  "path": "src/main.ts"\n}' },
  byteCount: 25,
};

function renderTool(label: string, status: 'completed' | 'failed' = 'completed'): string {
  return renderToStaticMarkup(createElement(ToolCallRow, {
    label,
    chip: null,
    status,
    blocks: [inputPayload, { ...payload, ordinal: 1 }],
  }));
}

test('expanded tool payloads use a compact copyable line-numbered surface', () => {
  const markup = renderTool('Bash', 'failed');

  assert.equal(markup.match(/data-tool-payload-code="true"/g)?.length, 2);
  assert.match(markup, /aria-label="Copy input"/);
  assert.match(markup, /aria-label="Copy output"/);
  assert.match(markup, />1<\/span>/);
  assert.match(markup, /overflow-wrap:anywhere/);
  assert.match(markup, />done<\/span>/);
});
