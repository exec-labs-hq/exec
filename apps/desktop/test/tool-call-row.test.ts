import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { HarnessContentBlock } from '../ui/entities/harness/model/content.js';
import { ToolCallRow } from '../ui/features/conversations/transcript/components/ToolCallRow.js';

const transcriptItemSource = readFileSync(
  new URL('../ui/features/conversations/transcript/components/TranscriptItem.tsx', import.meta.url),
  'utf8',
);
const transcriptViewportSource = readFileSync(
  new URL('../ui/features/conversations/transcript/components/TranscriptViewport.tsx', import.meta.url),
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
  // `clip`, not `hidden`. A hidden-overflow box is still a scroll container, so
  // anything wider than the column could scroll the whole transcript sideways
  // and leave the left edge of every message cut off with no way back.
  assert.match(
    transcriptViewportSource,
    /className="thread-scroller min-h-0 min-w-0 flex-1 overflow-x-clip overflow-y-auto"/,
  );
});

test('nothing in a tool row can hold the transcript open', () => {
  const source = [
    readFileSync(new URL('../ui/features/conversations/transcript/components/ToolCallRow.tsx', import.meta.url), 'utf8'),
    readFileSync(new URL('../ui/features/conversations/transcript/components/ToolPayloadSection.tsx', import.meta.url), 'utf8'),
    readFileSync(new URL('../ui/features/conversations/transcript/components/ToolPayloadCodeBlock.tsx', import.meta.url), 'utf8'),
  ].join('\n');

  // The label is harness-supplied and some harnesses put the whole command in
  // it. `shrink-0` there is what pushed rows past the pane.
  assert.doesNotMatch(source, /shrink-0[^"]*>\{label\}/);
  assert.match(source, /min-w-0 shrink truncate[^"]*"\s+title=\{label\}/);

  // `text-overflow: ellipsis` has no effect on a flex container, so a chip that
  // is both `inline-flex` and `truncate` never truncates.
  assert.doesNotMatch(source, /inline-flex[^"]*truncate/);

  // An implicit grid column is sized to its content's max-content width, so
  // every grid here declares its columns, and the column that carries text has
  // a floor of zero. Without it one long line widens the grid past its own
  // container.
  const grids = source.match(/className="grid [^"]*"/g) ?? [];
  assert.ok(grids.length >= 3, 'expected the two collapsibles and the line grid');
  for (const grid of grids) {
    assert.match(grid, /grid-cols-\[/, `${grid} must declare its columns`);
    assert.match(grid, /minmax\(0,/, `${grid} needs a zero floor on its text column`);
  }
});

test('final transcript tool presentation does not import Console turnlog code', () => {
  const finalSources = [
    '../ui/features/conversations/transcript/components/GenericContentBlocks.tsx',
    '../ui/features/conversations/transcript/components/useArtifactOutput.ts',
    '../ui/features/conversations/transcript/components/TranscriptItem.tsx',
    '../ui/features/conversations/transcript/components/TranscriptTurn.tsx',
  ].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');

  assert.doesNotMatch(finalSources, /console\/turnlog\//);
});

test('tool status uses primary for completed and destructive for failure, and user message is responsive', () => {
  const completedMarkup = renderTool('Read', 'completed');
  assert.match(completedMarkup, /bg-primary/);
  assert.doesNotMatch(completedMarkup, /bg-success/);

  const failedMarkup = renderTool('Read', 'failed');
  assert.match(failedMarkup, /bg-destructive/);
  assert.match(failedMarkup, /text-destructive/);
  assert.doesNotMatch(failedMarkup, /bg-danger/);
  assert.doesNotMatch(failedMarkup, /text-danger/);

  assert.match(transcriptItemSource, /bg-user-message/);
  assert.match(transcriptItemSource, /w-fit max-w-\[min\(100%,520px\)\]/);
  assert.doesNotMatch(transcriptItemSource, /max-w-\[680px\][^"]*bg-card/);
});
