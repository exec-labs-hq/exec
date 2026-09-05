import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ToolCallRow } from '../ui/console/turnlog/ToolCallRow.js';
import type { HarnessContentBlock } from '../ui/shared/ipc.js';

const threadViewSource = readFileSync(
  new URL('../ui/console/HarnessThreadView.tsx', import.meta.url),
  'utf8',
);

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

function leadingButton(markup: string): string {
  return markup.slice(0, markup.indexOf('</button>'));
}

test('every tool row renders the same stable disclosure chevron', () => {
  for (const label of ['Bash', 'Read', 'read_file', 'fs.open', 'cat', 'View']) {
    const markup = leadingButton(renderTool(label));

    assert.match(markup, /lucide-chevron-down/);
    assert.match(markup, /-rotate-90/);
    assert.doesNotMatch(markup, /lucide-file-code|lucide-arrow-up/);
    assert.doesNotMatch(markup, /group-hover\/row:(?:opacity-0|opacity-100)/);
  }

  const expandedMarkup = leadingButton(renderTool('Read', 'failed'));
  assert.match(expandedMarkup, /lucide-chevron-down/);
  assert.match(expandedMarkup, /rotate-0/);
  assert.doesNotMatch(expandedMarkup, /-rotate-90/);
});

test('expanded tool payloads use a compact copyable line-numbered surface', () => {
  const markup = renderTool('Bash', 'failed');

  assert.equal(markup.match(/data-tool-payload-code="true"/g)?.length, 2);
  assert.match(markup, /aria-label="Copy input"/);
  assert.match(markup, /aria-label="Copy output"/);
  assert.match(markup, />1<\/span>/);
  assert.match(markup, /overflow-wrap:anywhere/);
  assert.match(markup, />done<\/span>/);
});

test('tool and payload rows stay within the transcript width', () => {
  const markup = renderTool('Bash', 'failed');

  assert.doesNotMatch(markup, /w-\[calc\(100%\+6px\)\]|-mx-\[3px\]/);
  assert.match(markup, /overflow-x-hidden/);
  assert.match(
    threadViewSource,
    /className="thread-scroller min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"/,
  );
});
