import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { buildHarnessTranscript } from '../../model/harness-transcript/public.js';
import { TranscriptTurn } from '../TranscriptTurn.js';
import { ThreadReasoning } from '../ThreadReasoning.js';

function item(id: string, kind: 'tool' | 'thought' | 'answer'): HarnessLedgerItem {
  return {
    id, sequence: Number(id), source: 'harness', turnId: 'turn-1', parentItemId: null,
    kind: kind === 'answer' ? 'assistant_message' : 'activity',
    textContent: kind === 'tool' ? null : 'Inspect the file',
    payloadJson: kind === 'answer' ? null : JSON.stringify({
      kind: 'item_upsert', itemId: id, label: 'Read file', status: 'succeeded',
      semanticType: kind === 'thought' ? 'assistant.reasoning' : 'tool.call',
    }),
    contentSha256: null, createdAt: 1, contentBlocksTruncated: false,
    contentBlocks: kind === 'thought' ? [{
      id: `block-${id}`, blockKey: 'reasoning', ordinal: 0, contentModelVersion: 1,
      semanticType: 'assistant.reasoning', relation: null, label: null, mediaType: 'text/plain',
      revision: 1, storage: { kind: 'inline_text', text: 'Inspect the file' }, metadata: null,
      complete: true, contentSha256: null, byteCount: null,
    }] : [],
  };
}

function renderRows(kinds: readonly ('tool' | 'thought' | 'answer')[]): HTMLDivElement {
  const [turn] = buildHarnessTranscript(kinds.map((kind, index) => item(String(index + 1), kind)));
  if (turn?.kind !== 'turn') throw new Error('Expected a projected turn');
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(TranscriptTurn, {
    turn, incompleteTurns: new Set<string>(), completionSummary: null, latestCompletedTurn: null,
    conversationId: 'c', worktreePath: '/repo', decisionsByItemId: new Map(), settledByItemId: new Map(),
    onOpenAttachment: async () => undefined, onRespond: async () => undefined,
  }));
  return host;
}

test('thoughts show Lightbulb and connect in the same group as adjacent tool calls', () => {
  const host = renderRows(['tool', 'tool', 'thought', 'thought', 'tool']);
  expect(host.querySelectorAll('summary svg.lucide-lightbulb')).toHaveLength(2);
  const connectors = host.querySelectorAll('span.bg-border-strong');
  expect(connectors).toHaveLength(4);
  const group = connectors[0]?.parentElement?.parentElement;
  expect(group?.classList.contains('gap-1')).toBe(true);
  expect(group?.children).toHaveLength(5);
  expect(Array.from(connectors).every((line) => line.parentElement?.parentElement === group)).toBe(true);
  expect(group?.lastElementChild?.querySelector('span.bg-border-strong')).toBeNull();
});

test('assistant messages end the connected timeline', () => {
  const host = renderRows(['thought', 'tool', 'answer', 'thought', 'tool']);
  expect(host.querySelectorAll('span.bg-border-strong')).toHaveLength(2);
});

test('a standalone thought has its icon without an outgoing connector', () => {
  const host = renderRows(['thought']);
  expect(host.querySelector('summary svg.lucide-lightbulb')).not.toBeNull();
  expect(host.querySelector('span.bg-border-strong')).toBeNull();
});

test('a connected thought keeps one timeline when expanded', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ThreadReasoning text="Inspect the file" timeline="continue" />));
    const details = host.querySelector('details')!;
    const connector = host.querySelector('span.bg-border-strong');
    expect(connector).not.toBeNull();
    expect(details.contains(connector)).toBe(false);
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    expect(details.textContent).toContain('Inspect the file');
    expect(details.querySelector('summary svg.lucide-lightbulb')).not.toBeNull();
    expect(host.querySelectorAll('span.bg-border-strong')).toHaveLength(1);
    expect(details.querySelector('.border-l')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
