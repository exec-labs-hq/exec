import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import type { HarnessTranscriptTurn } from '../../model/harness-transcript/public.js';
import { turnArtifactIds, type TurnArtifact, type TurnArtifactsPort } from '../../model/turn-artifacts.js';
import { TurnArtifactsProvider } from '../../runtime/turn-artifacts-context.js';
import { TranscriptItem } from '../TranscriptItem.js';
import { TurnArtifactCards } from '../TurnArtifactCards.js';

let host: HTMLDivElement;
let root: Root;

const draft: TurnArtifact = { artifactId: 'art_1', slug: 'flow', title: 'Auth flow', draft: true };
const saved: TurnArtifact = { ...draft, draft: false };

function port(overrides: Partial<TurnArtifactsPort> = {}): TurnArtifactsPort {
  return {
    changedSince: vi.fn().mockResolvedValue([draft]),
    open: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue('saved'),
    ...overrides,
  };
}

async function show(value: TurnArtifactsPort | null, since: number | null = 100) {
  await act(async () => {
    root.render(
      <TurnArtifactsProvider value={value}>
        <TurnArtifactCards since={since} />
      </TurnArtifactsProvider>,
    );
  });
}
const press = async (label: string) =>
  act(async () => [...host.querySelectorAll('button')].find((el) => el.textContent?.includes(label))!.click());

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('nothing renders without a port, without a turn start, or when nothing was written', async () => {
  await show(null);
  expect(host.innerHTML).toBe('');
  const none = port({ changedSince: vi.fn().mockResolvedValue([]) });
  await show(none);
  expect(host.innerHTML).toBe('');
  const noTurn = port();
  await show(noTurn, null);
  expect(noTurn.changedSince).not.toHaveBeenCalled();
  expect(host.innerHTML).toBe('');
});

test('a card names the artifact, says where it lives, and asks for the turn start only', async () => {
  const p = port();
  await show(p, 1234);
  expect(p.changedSince).toHaveBeenCalledWith(1234);
  const card = host.querySelector('section[aria-label="Artifact Auth flow"]')!;
  expect(card.textContent).toContain('Auth flow');
  expect(card.textContent).toContain('Draft - not in your project yet');
  expect(card.textContent).not.toContain('—');
  expect(card.classList.contains('w-64')).toBe(true);
  expect(card.classList.contains('min-h-[124px]')).toBe(true);
  expect(card.classList.contains('flex-col')).toBe(true);
  expect(card.classList.contains('w-full')).toBe(false);
});

test('Open shows the artifact; a saved one has no Save button', async () => {
  const p = port({ changedSince: vi.fn().mockResolvedValue([saved]) });
  await show(p);
  expect(host.textContent).toContain('Saved to your project');
  expect([...host.querySelectorAll('button')].some((el) => el.textContent === 'Save')).toBe(false);
  await press('Open');
  expect(p.open).toHaveBeenCalledWith(saved);
});

test('Save on a draft saves and then refreshes the card to its saved state', async () => {
  const changedSince = vi.fn().mockResolvedValueOnce([draft]).mockResolvedValue([saved]);
  const p = port({ changedSince });
  await show(p);
  await press('Save');
  expect(p.save).toHaveBeenCalledWith(draft);
  expect(changedSince).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Saved to your project');
});

test('a save that needs a name explains where to type it, and failures are reported on the card', async () => {
  const p = port({ save: vi.fn().mockResolvedValueOnce('needs-name').mockRejectedValueOnce(new Error('no')) });
  await show(p);
  await press('Save');
  expect(host.querySelector('p[role="status"]')?.textContent).toBe('Name it in the artifact tab to save.');
  await press('Save');
  expect(host.querySelector('p[role="status"]')?.textContent).toBe('Could not save this artifact. Try again.');
  expect(host.textContent).toContain('Draft - not in your project yet');

  const failing = port({ open: vi.fn().mockRejectedValue(new Error('no')) });
  await show(failing);
  await press('Open');
  expect(host.querySelector('p[role="status"]')?.textContent).toBe('Could not open this artifact. Try again.');
});

test('a failed lookup shows nothing instead of an error', async () => {
  await show(port({ changedSince: vi.fn().mockRejectedValue(new Error('offline')) }));
  expect(host.innerHTML).toBe('');
});

test('the card sits between the message and its action footer, and only when the footer shows', async () => {
  const message: HarnessLedgerItem = {
    id: 'a1', sequence: 2, source: 'harness', kind: 'assistant_message', turnId: 't', parentItemId: null,
    textContent: 'Done.', payloadJson: null, contentSha256: null, createdAt: 2, contentBlocks: [], contentBlocksTruncated: false,
  };
  const render = (props: { isLastAssistantItem: boolean; turnSettled: boolean }) =>
    act(async () => {
      root.render(
        <TranscriptItem
          item={message}
          onOpenAttachment={vi.fn()}
          onRespond={vi.fn()}
          beforeFooter={<div data-testid="card">card</div>}
          {...props}
        />,
      );
    });
  await render({ isLastAssistantItem: true, turnSettled: true });
  const card = host.querySelector('[data-testid="card"]')!;
  const footer = host.querySelector('button[aria-label="Copy message"]')!;
  expect(card.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await render({ isLastAssistantItem: true, turnSettled: false });
  expect(host.querySelector('[data-testid="card"]')).toBeNull();
  await render({ isLastAssistantItem: false, turnSettled: true });
  expect(host.querySelector('[data-testid="card"]')).toBeNull();
});

test('publication from another surface refreshes the card and subscriptions stop on unmount', async () => {
  let notify!: () => void;
  const stop = vi.fn();
  const changedSince = vi.fn().mockResolvedValueOnce([draft]).mockResolvedValue([saved]);
  const value = { ...port({ changedSince }), subscribe: (listener: () => void) => { notify = listener; return stop; } };
  await show(value);
  expect(typeof notify).toBe('function');
  await act(async () => notify());
  expect(host.textContent).toContain('Saved to your project');
  await show(null);
  expect(stop).toHaveBeenCalledOnce();
});

test('turnArtifactIds and TurnArtifactCards only surface artifacts touched by this chat turn, not other bucket artifacts', async () => {
  const otherBucketArtifact: TurnArtifact = {
    artifactId: 'art_22222222-2222-2222-2222-222222222222',
    slug: 'rate-limit',
    title: 'API Rate-Limiting Algorithm',
    draft: false,
  };
  const chatTurnArtifact: TurnArtifact = {
    artifactId: 'art_11111111-1111-1111-1111-111111111111',
    slug: 'page-qa',
    title: 'Page QA',
    draft: true,
  };

  const turn: HarnessTranscriptTurn = {
    kind: 'turn',
    id: 'turn-1',
    rows: [
      {
        kind: 'activity_run',
        activities: [{ id: 'act-1', label: 'artifact_list', status: 'completed' }],
        items: [
          {
            id: 'item-list',
            sequence: 1,
            source: 'harness',
            kind: 'activity',
            turnId: 'turn-1',
            parentItemId: null,
            textContent: null,
            payloadJson: JSON.stringify({ label: 'mcp__exec__artifact_list' }),
            contentSha256: null,
            createdAt: 100,
            contentBlocks: [
              {
                id: 'b-list',
                contentModelVersion: 1,
                revision: 1,
                blockKey: 'output',
                ordinal: 1,
                semanticType: 'tool.output',
                relation: 'result',
                label: 'Output',
                mediaType: 'application/json',
                byteCount: null,
                contentSha256: null,
                complete: true,
                metadata: null,
                storage: {
                  kind: 'inline_json',
                  value: { artifacts: [otherBucketArtifact, chatTurnArtifact] },
                },
              },
            ],
            contentBlocksTruncated: false,
          },
          {
            id: 'item-write',
            sequence: 2,
            source: 'harness',
            kind: 'activity',
            turnId: 'turn-1',
            parentItemId: null,
            textContent: null,
            payloadJson: JSON.stringify({ label: 'mcp__exec__artifact_write' }),
            contentSha256: null,
            createdAt: 101,
            contentBlocks: [
              {
                id: 'b-write',
                contentModelVersion: 1,
                revision: 1,
                blockKey: 'output',
                ordinal: 1,
                semanticType: 'tool.output',
                relation: 'result',
                label: 'Output',
                mediaType: 'application/json',
                byteCount: null,
                contentSha256: null,
                complete: true,
                metadata: null,
                storage: {
                  kind: 'inline_json',
                  value: { artifactId: chatTurnArtifact.artifactId, version: 'v1' },
                },
              },
            ],
            contentBlocksTruncated: false,
          },
        ],
      },
    ],
  };

  const ids = turnArtifactIds(turn);
  expect(ids).toEqual([chatTurnArtifact.artifactId]);

  const bucketPort = port({
    changedSince: vi.fn().mockResolvedValue([otherBucketArtifact, chatTurnArtifact]),
  });
  await act(async () => {
    root.render(
      <TurnArtifactsProvider value={bucketPort}>
        <TurnArtifactCards since={100} artifactIds={ids} />
      </TurnArtifactsProvider>,
    );
  });

  expect(host.textContent).toContain('Page QA');
  expect(host.textContent).not.toContain('API Rate-Limiting Algorithm');
});
