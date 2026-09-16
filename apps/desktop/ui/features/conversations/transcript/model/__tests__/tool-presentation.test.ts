import { expect, test } from 'vitest';

import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import {
  decodeBase64Text,
  formatByteCount,
  isHiddenBlock,
  presentBlock,
  toolChipText,
} from '../tool-presentation.js';

function block(overrides: Partial<HarnessContentBlock> = {}): HarnessContentBlock {
  return {
    id: 'block_1',
    blockKey: 'tool.output',
    ordinal: 0,
    contentModelVersion: 1,
    semanticType: 'tool.output',
    relation: 'result',
    label: null,
    mediaType: 'text/plain',
    revision: 1,
    storage: { kind: 'inline_text', text: 'Saved output' },
    metadata: null,
    complete: true,
    contentSha256: null,
    byteCount: 12,
    ...overrides,
  };
}

test('tool presentation preserves diff detail while bounding an inline payload', () => {
  const presented = presentBlock(block({
    storage: { kind: 'inline_text', text: '+added\n-removed\ncontext\nfour\nfive\nsix\nseven\neight\nnine\n' },
  }));

  expect(presented.title).toBe('Output');
  expect(presented.totalLines).toBe(9);
  expect(presented.truncated).toBe(true);
  expect(presented.lines).toEqual([
    { text: '+added', tone: 'add' },
    { text: '-removed', tone: 'remove' },
    { text: 'context', tone: 'plain' },
  ]);
});

test('tool presentation surfaces a nested failure without hiding artifact storage', () => {
  const failed = presentBlock(block({
    storage: { kind: 'inline_json', value: { output: JSON.stringify({ error: 'Could not read the saved file.' }) } },
  }), true);
  const artifact = presentBlock(block({
    semanticType: 'assistant.text',
    storage: { kind: 'artifact', artifactId: 'artifact_1' },
  }));

  expect(failed.body).toBe('Could not read the saved file.');
  expect(failed.lines).toEqual([{ text: 'Could not read the saved file.', tone: 'danger' }]);
  expect(artifact.body).toBeNull();
  expect(artifact.artifactId).toBe('artifact_1');
  expect(isHiddenBlock(block({ semanticType: 'assistant.text' }))).toBe(true);
});

test('tool chips and artifact text use truthful human-readable values', () => {
  const input = block({
    semanticType: 'tool.input',
    storage: { kind: 'inline_json', value: { file_path: 'src/main.ts' } },
  });

  expect(toolChipText(undefined, [input])).toBe('src/main.ts');
  expect(decodeBase64Text('4pyT')).toBe('✓');
  expect(formatByteCount(2_048)).toBe('2.0 KB');
  expect(formatByteCount(-1)).toBeNull();
});
