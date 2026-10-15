import { expect, test } from 'vitest';

import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import {
  decodeBase64Text,
  formatByteCount,
  isHiddenBlock,
  presentBlock,
  toolChipText,
} from '../tool-presentation.js';
import { toolFailureDetail } from '../tool-presentation/failure-detail.js';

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

test('a failed JSON payload preserves the error before unwrapping successful stdout', () => {
  const failed = presentBlock(block({ storage: { kind: 'inline_json', value: {
    stdout: 'First file read successfully.', error: { message: 'Second file does not exist.' },
  } } }), true);
  expect(failed.body).toBe('Second file does not exist.');
});

test('the error inspector retains merged output beyond the inline preview', () => {
  const output = ['# Request', '', 'Read two files', '', 'cat: contract.md: No such file or directory',
    ...Array.from({ length: 48 }, () => 'Plan content')].join('\n');
  const detail = toolFailureDetail([block({ storage: { kind: 'inline_text', text: output } })]);
  expect(detail.title).toBe('Recorded output');
  expect(detail.text).toBe(output);
  expect(detail.text).toContain('No such file or directory');
});

test('dedicated diagnostics take precedence over ordinary output', () => {
  const error = block({ id: 'stderr', semanticType: 'process.stderr', relation: 'error',
    storage: { kind: 'inline_text', text: 'Permission denied' } });
  expect(toolFailureDetail([block(), error])).toMatchObject({ title: 'Error details', text: 'Permission denied', block: error });
});

test('structured errors retain their message instead of stdout', () => {
  const detail = toolFailureDetail([block({ storage: { kind: 'inline_json',
    value: { stdout: 'Saved file', error: { message: 'Permission denied' } } } })]);
  expect(detail).toMatchObject({ title: 'Error details', text: 'Permission denied' });
});

test('missing error details do not fall back to command arguments or exit metadata', () => {
  const detail = toolFailureDetail([block({ semanticType: 'tool.input' }), block({ semanticType: 'tool.exit' })]);
  expect(detail).toMatchObject({ text: null, block: null, truncated: false });
});

test('large diagnostics are bounded and preserve the original block for the full viewer', () => {
  const output = block({ storage: { kind: 'inline_text', text: 'x'.repeat(30_000) } });
  const detail = toolFailureDetail([output]);
  expect(detail.text?.length).toBe(20_000);
  expect(detail.truncated).toBe(true);
  expect(detail.block).toBe(output);
});

test('artifact diagnostics remain inspectable without claiming an inline message', () => {
  const error = block({ semanticType: 'process.stderr', relation: 'error', storage: { kind: 'artifact', artifactId: 'stderr' } });
  expect(toolFailureDetail([error])).toMatchObject({ title: 'Error details', text: null, block: error });
});

test('an empty error stream cannot hide useful output or later diagnostics', () => {
  const empty = block({ semanticType: 'tool.error', relation: 'error', storage: { kind: 'inline_text', text: '  ' } });
  expect(toolFailureDetail([empty, block()])).toMatchObject({ title: 'Recorded output', text: 'Saved output' });
  const useful = block({ semanticType: 'process.stderr', relation: 'error', storage: { kind: 'inline_text', text: 'Permission denied' } });
  expect(toolFailureDetail([empty, useful])).toMatchObject({ title: 'Error details', text: 'Permission denied' });
});

test('cyclic structured errors remain bounded during extraction', () => {
  const value: { error?: unknown; stdout: string } = { stdout: 'Saved output' };
  value.error = value;
  expect(toolFailureDetail([block({ storage: { kind: 'inline_json', value } })]).text).toBe('Saved output');
});
