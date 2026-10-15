import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { GenericContentBlocks } from '../GenericContentBlocks.js';
import { TaskCompletionSummary } from '../TaskCompletionSummary.js';
import { ThreadActivityTrace } from '../ThreadActivityTrace.js';
import { ThreadAssistantMessage } from '../ThreadAssistantMessage.js';
import { ThreadReasoning } from '../ThreadReasoning.js';
import { ToolCallRow } from '../ToolCallRow.js';
import { ToolPayloadSection } from '../ToolPayloadSection.js';

const output: HarnessContentBlock = {
  id: 'output', blockKey: 'output', ordinal: 1, contentModelVersion: 1,
  semanticType: 'tool.output', relation: 'result', label: null, mediaType: 'text/plain',
  revision: 1, storage: { kind: 'inline_text', text: 'Saved output' }, metadata: null,
  complete: true, contentSha256: null, byteCount: 12,
};
const input: HarnessContentBlock = {
  ...output, id: 'input', blockKey: 'input', ordinal: 0, semanticType: 'tool.input', relation: 'input',
};
const saved: HarnessLedgerItem = {
  id: 'saved', sequence: 1, kind: 'activity', source: 'harness', turnId: null,
  parentItemId: null, textContent: null, payloadJson: null, contentSha256: null, createdAt: 1,
  contentBlocks: [{ ...output, semanticType: 'vendor.output' }], contentBlocksTruncated: false,
};

function render(node: ReactElement): HTMLDivElement {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(node);
  return host;
}

function expectQuiet(control: Element): void {
  for (const element of [control, ...control.querySelectorAll('*')]) {
    expect([...element.classList].filter((name) =>
      name === 'interactive-surface' || name === 'interactive-card'
      || /^(?:hover|group-hover(?:\/[^:]+)?):/u.test(name))).toEqual([]);
  }
  expect(control.classList.contains('focus-visible:ring-2')).toBe(true);
}

test.each(['completed', 'failed'] as const)('%s tool-call disclosures have no hover paint', (status) => {
  const host = render(<ToolCallRow label="Called read_file" chip="plan.md" status={status}
    blocks={[input, output]} onOpenOutput={() => {}} />);
  const disclosures = host.querySelectorAll('button:not([aria-label^="Copy"]):not([aria-label^="Show all"]):not([aria-label^="View error"])');
  expect(disclosures.length).toBeGreaterThanOrEqual(3);
  disclosures.forEach(expectQuiet);
  expect(host.querySelector('[aria-label="Copy output"]')?.classList.contains('interactive-surface')).toBe(true);
});

test.each(['Input', 'Output'] as const)('%s labels stay quiet while Copy remains an action', (title) => {
  const host = render(<ToolPayloadSection section={{ title, blocks: [title === 'Input' ? input : output] }}
    failed={false} onOpenOutput={() => {}} />);
  expectQuiet(host.querySelector('button[aria-expanded]')!);
  const showAll = host.querySelector(`[aria-label="Show all ${title.toLowerCase()}"]`)!;
  expect(showAll.classList.contains('interactive-surface')).toBe(false);
  expect(host.querySelector(`[aria-label="Copy ${title.toLowerCase()}"]`)?.classList.contains('interactive-surface')).toBe(true);
});

test.each([false, true])('saved and streaming thought labels have no hover paint (streaming=%s)', (streaming) => {
  const host = render(<ThreadReasoning text="Check the existing component." streaming={streaming} />);
  expectQuiet(host.querySelector('summary')!);
  expect(host.querySelector('details')?.open).toBe(streaming);
});

test.each([
  ['saved content', <GenericContentBlocks item={saved} ArtifactBlock={() => null} />, 'summary'],
  ['completed result', <ThreadAssistantMessage content="- [x] Saved the file." />, 'summary'],
  ['activity', <ThreadActivityTrace entries={[{ id: 'read', label: 'Read plan.md', status: 'completed' }]} />, 'button[aria-expanded]'],
  ['change summary', <TaskCompletionSummary summary={{ filesChanged: 1, additions: 2, removals: 0,
    changedLines: 2, updatedFiles: 1, addedFiles: 0, removedFiles: 0, preview: [] }} />, 'button[aria-expanded]'],
] as const)('%s disclosure stays quiet', (_name, node, selector) => {
  const host = render(node);
  expectQuiet(host.querySelector(selector)!);
});

test('quiet tool-call, Input and Output disclosures still open and close independently', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ToolCallRow label="Called read_file" chip={null}
      status="completed" blocks={[input, output]} />));
    const controls = [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')];
    expect(controls).toHaveLength(3);
    for (const control of controls) {
      expectQuiet(control);
      expect(control.getAttribute('aria-expanded')).toBe('false');
      await act(async () => control.click());
      expect(control.getAttribute('aria-expanded')).toBe('true');
    }
    await act(async () => controls[1]!.click());
    expect(controls.map((control) => control.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'true']);
  } finally {
    await act(async () => root.unmount());
  }
});
