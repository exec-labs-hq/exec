import { describe, expect, test } from 'vitest';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import type { HarnessTranscriptTurn } from '../harness-transcript/contracts.js';
import { serializeTurnResponse } from '../turn-response-copy.js';

const block = (overrides: Partial<HarnessContentBlock> = {}): HarnessContentBlock => ({
  id: 'block_1',
  blockKey: 'block_1',
  ordinal: 0,
  contentModelVersion: 1,
  semanticType: 'tool.output',
  relation: null,
  label: null,
  mediaType: 'text/plain',
  revision: 1,
  storage: { kind: 'inline_text', text: 'Output text' },
  metadata: null,
  complete: true,
  contentSha256: null,
  byteCount: 11,
  ...overrides,
});

const item = (overrides: Partial<HarnessLedgerItem> = {}): HarnessLedgerItem => ({
  id: 'item_1',
  sequence: 1,
  source: 'harness',
  kind: 'assistant_message',
  turnId: 'turn_1',
  parentItemId: null,
  textContent: 'Assistant reply',
  payloadJson: null,
  contentSha256: null,
  createdAt: 1,
  contentBlocks: [],
  contentBlocksTruncated: false,
  ...overrides,
});

describe('serializeTurnResponse', () => {
  test('serializes a simple assistant message', () => {
    const turn: HarnessTranscriptTurn = {
      kind: 'turn',
      id: 'turn_1',
      rows: [{ kind: 'item', item: item({ textContent: 'I will help you with that.' }) }],
    };
    expect(serializeTurnResponse(turn)).toBe('I will help you with that.');
  });

  test('serializes assistant messages and tool calls with input and output', () => {
    const inputBlock = block({
      id: 'in_1',
      semanticType: 'tool.input',
      storage: { kind: 'inline_json', value: { path: 'src/main.ts' } },
    });
    const outputBlock = block({
      id: 'out_1',
      semanticType: 'tool.output',
      storage: { kind: 'inline_text', text: 'export const main = 42;' },
    });

    const turn: HarnessTranscriptTurn = {
      kind: 'turn',
      id: 'turn_1',
      rows: [
        { kind: 'item', item: item({ textContent: 'Reading file...' }) },
        {
          kind: 'activity_run',
          activities: [{ id: 'act_1', label: 'Read', detail: 'src/main.ts', status: 'completed' }],
          items: [
            item({
              id: 'act_item_1',
              kind: 'activity',
              contentBlocks: [inputBlock, outputBlock],
            }),
          ],
        },
        { kind: 'item', item: item({ textContent: 'The main value is 42.' }) },
      ],
    };

    const expected = [
      'Reading file...',
      'Tool Call: Read (src/main.ts)\nInput:\n{\n  "path": "src/main.ts"\n}\nOutput:\nexport const main = 42;',
      'The main value is 42.',
    ].join('\n\n');

    expect(serializeTurnResponse(turn)).toBe(expected);
  });

  test('serializes lone activity tool calls', () => {
    const inputBlock = block({
      id: 'in_1',
      semanticType: 'tool.input',
      storage: { kind: 'inline_text', text: 'ls -la' },
    });
    const outputBlock = block({
      id: 'out_1',
      semanticType: 'tool.output',
      storage: { kind: 'inline_text', text: 'total 0' },
    });

    const turn: HarnessTranscriptTurn = {
      kind: 'turn',
      id: 'turn_1',
      rows: [
        {
          kind: 'item',
          item: item({
            id: 'act_1',
            kind: 'activity',
            payloadJson: JSON.stringify({ itemId: 'act_1', label: 'Bash', detail: 'ls -la', status: 'succeeded' }),
            contentBlocks: [inputBlock, outputBlock],
          }),
        },
      ],
    };

    expect(serializeTurnResponse(turn)).toBe(
      'Tool Call: Bash (ls -la)\nInput:\nls -la\nOutput:\ntotal 0',
    );
  });

  test('handles failed tool calls and error messages', () => {
    const inputBlock = block({
      id: 'in_1',
      semanticType: 'tool.input',
      storage: { kind: 'inline_json', value: { command: 'false' } },
    });
    const outputBlock = block({
      id: 'out_1',
      semanticType: 'tool.output',
      storage: { kind: 'inline_json', value: { error: 'Process exited with code 1' } },
    });

    const turn: HarnessTranscriptTurn = {
      kind: 'turn',
      id: 'turn_1',
      rows: [
        {
          kind: 'activity_run',
          activities: [{ id: 'act_1', label: 'Bash', detail: 'false', status: 'failed' }],
          items: [
            item({
              id: 'act_item_1',
              kind: 'activity',
              contentBlocks: [inputBlock, outputBlock],
            }),
          ],
        },
        {
          kind: 'item',
          item: item({
            id: 'err_1',
            kind: 'error',
            textContent: 'Task failed.',
            payloadJson: JSON.stringify({ failure: { message: 'Task failed.' } }),
          }),
        },
      ],
    };

    expect(serializeTurnResponse(turn)).toBe(
      'Tool Call: Bash (false)\nInput:\n{\n  "command": "false"\n}\nOutput:\n{\n  "error": "Process exited with code 1"\n}\n\nError: Task failed.',
    );
  });

  test('returns empty string for turns with no rows', () => {
    const turn: HarnessTranscriptTurn = {
      kind: 'turn',
      id: 'turn_1',
      rows: [],
    };
    expect(serializeTurnResponse(turn)).toBe('');
  });

  test('copy groups returned content once and preserves parameters with envelope-named keys', () => {
    const turn: HarnessTranscriptTurn = {
      kind: 'turn', id: 'turn_1', rows: [{ kind: 'activity_run',
        activities: [{ id: 'act_1', label: 'Search', status: 'completed' }],
        items: [item({ kind: 'activity', contentBlocks: [
          block({ semanticType: 'tool.input', label: 'Parameters', storage: { kind: 'inline_json',
            value: { text: 'needle', path: 'src/main.ts' } } }),
          block({ id: 'identity', semanticType: 'tool.identity', label: 'Tool', ordinal: 1 }),
          block({ id: 'output', label: 'Result', ordinal: 2 }),
          block({ id: 'details', semanticType: 'tool.details', label: 'Details', ordinal: 3,
            storage: { kind: 'inline_text', text: 'Additional result' } }),
        ] })],
      }],
    };
    expect(serializeTurnResponse(turn)).toBe('Tool Call: Search (src/main.ts)\nInput:\n{\n  "text": "needle",\n  "path": "src/main.ts"\n}\nOutput:\nOutput text\n\nAdditional result');
  });
});
