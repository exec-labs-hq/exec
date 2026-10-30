import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';

import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { openOutputTab } from '../../../../../entities/workspace-tab/model/output-tabs.js';
import { emptyWorkspaceTabs } from '../../../../../entities/workspace-tab/model/state.js';
import { readHarnessArtifactRange } from '../../../../../platform/tauri/harness/artifacts.js';
import { ToolCallRow } from '../ToolCallRow.js';

vi.mock('../../../../../platform/tauri/harness/artifacts.js', () => ({
  readHarnessArtifactRange: vi.fn(async () => {
    const text = JSON.stringify({ content: [{ type: 'text', text: 'Saved output' }] });
    return { offset: 0, byteCount: text.length, totalBytes: text.length, dataBase64: btoa(text) };
  }),
}));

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
  assert.match(markup, /truncate whitespace-pre/);
  assert.match(markup, />done<\/span>/);
});

test('tool payloads have only Input and Output sections and retain complete JSON parameters', () => {
  const blocks: HarnessContentBlock[] = [
    { ...inputPayload, byteCount: null, label: 'Parameters', storage: { kind: 'inline_json',
      value: { text: 'needle', path: 'src/main.ts', output: 'a parameter, not a result' } } },
    { ...payload, id: 'identity', semanticType: 'tool.identity', label: 'Tool', byteCount: null },
    { ...payload, label: 'Result', byteCount: null },
    { ...payload, id: 'details', semanticType: 'tool.details', label: 'Details', byteCount: null,
      storage: { kind: 'inline_text', text: 'Additional returned content' } },
    { ...payload, id: 'text', semanticType: 'tool.output.text', byteCount: null,
      storage: { kind: 'inline_text', text: 'Second result block' } },
  ];
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ToolCallRow, {
    label: 'Read file', chip: null, status: 'completed', blocks,
  }));
  const sections = [...host.querySelectorAll('button[aria-expanded]')].slice(1);
  assert.deepEqual(sections.map((section) => section.textContent), ['Input', 'Output']);
  assert.equal([...host.querySelectorAll('span')].filter((span) => span.textContent === 'Input').length, 1);
  assert.equal([...host.querySelectorAll('span')].filter((span) => span.textContent === 'Output').length, 1);
  assert.match(host.textContent ?? '', /src\/main.ts/);
  assert.match(host.textContent ?? '', /a parameter, not a result/);
  assert.match(host.textContent ?? '', /Additional returned content/);
  assert.match(host.textContent ?? '', /Second result block/);
});

test('a failed row starts fully collapsed like any other tool call', () => {
  const host = document.createElement('div');
  host.innerHTML = renderTool('Bash', 'failed');
  const sections = [...host.querySelectorAll('button[aria-expanded]')].slice(1);
  assert.deepEqual(sections.map((section) => section.getAttribute('aria-expanded')), ['false', 'false']);
});

test('full-output actions retain original artifact identity and complete JSON parameters', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const value = { text: 'needle', paths: Array.from({ length: 10 }, (_, index) => `src/file-${index}.ts`) };
  const input: HarnessContentBlock = { ...inputPayload, storage: { kind: 'inline_json', value } };
  const artifact: HarnessContentBlock = { ...payload, storage: { kind: 'artifact', artifactId: 'result-1' } };
  const calls: unknown[][] = [];
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ToolCallRow, {
      label: 'Search', chip: null, status: 'completed', blocks: [input, artifact],
      onOpenOutput: (...args) => { calls.push(args); },
    })));
    for (const button of host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')) {
      await act(async () => button.click());
    }
    const actions = [...host.querySelectorAll('button')].filter((button) => button.textContent?.startsWith('Show all'));
    assert.equal(actions.length, 2);
    for (const button of actions) await act(async () => button.click());
    assert.deepEqual(calls[0]?.[0], { ...input, id: 'input.io-input' });
    assert.equal(calls[0]?.[1], 'Input');
    assert.deepEqual(JSON.parse(String(calls[0]?.[2])), value);
    assert.deepEqual(calls[1], [{ ...artifact, id: 'result.io-output' }, 'Output', null]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('Show all opens complete eleven-line input and minified MCP output in separate tabs', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const inputText = Array.from({ length: 11 }, (_, index) => `line ${index + 1}`).join('\n');
  const outputText = JSON.stringify({ content: [{ type: 'text', text: 'x'.repeat(20_000) }] });
  const blocks: HarnessContentBlock[] = [
    { ...inputPayload, storage: { kind: 'inline_text', text: inputText } },
    { ...payload, storage: { kind: 'inline_text', text: outputText } },
  ];
  let tabs = emptyWorkspaceTabs();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ToolCallRow, {
      label: 'Called canvas_models', chip: null, status: 'completed', blocks,
      onOpenOutput: (block, title, body) => {
        tabs = openOutputTab(tabs, { blockId: block.id, conversationId: 'chat-1', title,
          body: body ?? null, artifactId: null, mediaType: block.mediaType, byteCount: block.byteCount });
      },
    })));
    for (const button of host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')) {
      await act(async () => button.click());
    }
    const previews = host.querySelectorAll('[data-tool-payload-code="true"]');
    assert.equal(previews[0]?.querySelectorAll('.grid').length, 5);
    assert.ok((previews[1]?.textContent?.length ?? 0) < 300);
    const actions = [...host.querySelectorAll('button')].filter((button) => button.textContent?.startsWith('Show all'));
    assert.deepEqual(actions.map((button) => button.textContent), ['Show all 11 lines', 'Show all']);
    for (const button of actions) await act(async () => button.click());
    assert.equal(tabs.tabs.length, 2);
    assert.deepEqual(tabs.tabs.map((tab) => tab.kind === 'output' ? tab.body : null), [inputText, outputText]);
    assert.equal(tabs.activeId, tabs.tabs[1]?.id);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('a call with nothing to reveal is a static row, not a disabled button', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ToolCallRow, {
    label: 'Slept for 45s', chip: null, status: 'completed', blocks: [],
  }));
  assert.equal(host.querySelectorAll('button').length, 0);
  assert.equal(host.querySelectorAll('[aria-expanded]').length, 0);
  assert.match(host.textContent ?? '', /Slept for 45s/);
});

test('a failed call with nothing to reveal has no dead controls', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ToolCallRow, {
    label: 'Called canvas_models', chip: null, status: 'failed', blocks: [],
  }));
  assert.equal(host.querySelectorAll('[disabled]').length, 0);
  assert.equal(host.querySelectorAll('[aria-expanded]').length, 0);
  assert.match(host.textContent ?? '', /Called canvas_models/);
});

test('a failed call with a payload keeps one disclosure control', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ToolCallRow, {
    label: 'Bash', chip: null, status: 'failed', blocks: [payload],
  }));
  assert.equal(host.querySelectorAll('button[aria-expanded]').length >= 1, true);
  assert.equal(host.querySelectorAll('[disabled]').length, 0);
});

test('a call with a payload stays an expandable button', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ToolCallRow, {
    label: 'Bash', chip: null, status: 'completed', blocks: [payload],
  }));
  const toggle = host.querySelector('button[aria-expanded]');
  assert.ok(toggle);
  assert.equal(toggle.hasAttribute('disabled'), false);
});

test('the KRONOS session preview, timing details and full artifact have one output action', () => {
  const blocks: HarnessContentBlock[] = [
    { ...payload, id: 'preview', blockKey: 'output', semanticType: 'tool.output.preview', ordinal: 4,
      storage: { kind: 'inline_text', text: '{"content":[{"type":"text","text":"models"}]}\n\n[0 bytes omitted. Full output: /owned/output.json]\n\ntail' } },
    { ...payload, id: 'details', blockKey: 'details', semanticType: 'tool.details', ordinal: 8,
      storage: { kind: 'inline_json', value: { durationMs: 82, readOnlyHint: true } } },
    { ...payload, id: 'full', blockKey: 'output.full', ordinal: 10004,
      storage: { kind: 'artifact', artifactId: 'models-full' }, mediaType: 'application/json' },
  ];
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ToolCallRow, {
    label: 'Called canvas_models', chip: null, status: 'completed', blocks, onOpenOutput: () => {},
  }));
  assert.equal([...host.querySelectorAll('button')].filter((button) => button.textContent?.startsWith('Show all')).length, 1);
  assert.equal(host.querySelectorAll('[data-tool-payload-code="true"]').length, 1);
  assert.doesNotMatch(host.textContent ?? '', /durationMs|readOnlyHint|bytes omitted|Saved separately|tail/);
});


test('saved output loads a bounded prefix and a failed preview never remains loading', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const calls: unknown[][] = [];
  const artifact: HarnessContentBlock = { ...payload, storage: { kind: 'artifact', artifactId: 'saved-output' } };
  try {
    await act(async () => root.render(createElement(ToolCallRow, {
      label: 'Called canvas_models', chip: null, status: 'failed', blocks: [artifact],
      onOpenOutput: (...args) => { calls.push(args); },
    })));
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')].filter((b) => b.textContent === 'Output').forEach((b) => b.click()); });
    assert.equal(host.querySelectorAll('[data-tool-payload-code="true"] .grid').length, 1);
    const action = host.querySelector<HTMLButtonElement>('[aria-label="Show all output"]');
    assert.ok(action);
    await act(async () => action.click());
    assert.equal(calls.length, 1);
    assert.deepEqual((calls[0]?.[0] as HarnessContentBlock).storage, artifact.storage);
    assert.equal(calls[0]?.[2], null);
    vi.mocked(readHarnessArtifactRange).mockRejectedValueOnce(new Error('Unavailable'));
    await act(async () => root.render(createElement(ToolCallRow, {
      label: 'Called canvas_screenshot', chip: null, status: 'failed',
      blocks: [{ ...artifact, storage: { kind: 'artifact', artifactId: 'unavailable-output' } }],
      onOpenOutput: () => {},
    })));
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')].filter((b) => b.textContent === 'Output').forEach((b) => b.click()); });
    assert.doesNotMatch(host.textContent ?? '', /Loading output preview/);
    assert.match(host.textContent ?? '', /Preview unavailable/);
    assert.equal(host.querySelectorAll('[aria-label="Show all output"]').length, 1);
  } finally {
    await act(async () => root.unmount());
  }
});
