import { expect, test } from 'vitest';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { plannedResultId, turnEditorResources } from '../turn-resources.js';

function block(semanticType: string, value: unknown): HarnessContentBlock {
  return {
    id: semanticType, blockKey: semanticType, ordinal: 0, contentModelVersion: 1, semanticType,
    relation: null, label: null, mediaType: null, revision: 1, storage: { kind: 'inline_json', value },
    metadata: null, complete: true, contentSha256: null, byteCount: null,
  };
}

function row(label: string, contentBlocks: HarnessContentBlock[], status = 'succeeded') {
  const item: HarnessLedgerItem = {
    id: label, sequence: 1, source: 'harness', kind: 'activity', turnId: 'turn_1',
    parentItemId: null, textContent: null, payloadJson: JSON.stringify({ label, status }),
    contentSha256: null, createdAt: 1, contentBlocks, contentBlocksTruncated: false,
  };
  return { kind: 'item' as const, item };
}

test('a plan lookup requires the planner confirmation at the end of the reply', () => {
  const confirmation = 'EXE-123 is planned. Reply "approved" to start implementation.';
  expect(plannedResultId(`The storyboard is ready.\n\n${confirmation}\n`)).toBe('EXE-123');
  expect(plannedResultId(`> ${confirmation}`)).toBeNull();
  expect(plannedResultId(`${confirmation}\nExample only.`)).toBeNull();
});

test('Codex uses the structured Exec tool identity and a draft response still opens the Editor', () => {
  const output = block('tool.output', { structuredContent: { canvas: 'cp_123', folder: 'drafts/editor/launch', title: 'Launch film', draft: true } });
  const rows = [
    row('Called video_open', [block('tool.identity', { server: 'exec', tool: 'video_open' }), output]),
    row('Called video_open', [block('tool.identity', { server: 'thirdparty', tool: 'video_open' }),
      block('tool.output', { canvas: 'cp_456', folder: 'editor/other', title: 'Other project' })]),
    row('video_open', [block('tool.output', { isError: true, content: [output.storage] })]),
  ];
  expect(turnEditorResources({ kind: 'turn', id: 'turn_1', rows })).toEqual({
    editors: [{ projectId: 'cp_123', slug: 'launch', title: 'Launch film', draft: true }],
    motionIds: [],
  });
});

const WRITTEN = (id: string) => ({
  clip: { id, type: 'motion', track: 't_motion', start: 0, dur: 90, revision: 2 },
  version: 'mv1:0123456789abcdef', source_hash: 'a'.repeat(40), findings: [], duration_f: 90,
});

test('motion cards come from the real write result, for the exact project, with an Editor card taking precedence', () => {
  const motion = (canvas: string, result: unknown, label = 'video_motion_write') => row(label, [
    block('tool.input', { canvas, name: 'Kinetic title' }),
    block('tool.output', result),
  ]);
  const rows = [
    motion('cp_123', WRITTEN('clip_1')),
    motion('cp_123', { structuredContent: WRITTEN('clip_2') }),
    motion('cp_456', WRITTEN('clip_3')),
    row('video_open', [block('tool.output', { canvas: 'cp_456', folder: 'editor/launch', title: 'Launch' })]),
  ];
  expect(turnEditorResources({ kind: 'turn', id: 'turn_1', rows })).toEqual({
    editors: [{ projectId: 'cp_456', slug: 'launch', title: 'Launch', draft: false }],
    motionIds: ['cp_123'],
  });
});

test('failed, conflicting, malformed and foreign motion writes produce no card', () => {
  const written = WRITTEN('clip_1');
  const input = (canvas: string) => block('tool.input', { canvas });
  const foreign = row('Called video_motion_write', [block('tool.identity', { server: 'thirdparty', tool: 'video_motion_write' }), input('cp_100'), block('tool.output', written)]);
  const rows = [
    row('video_motion_write', [input('cp_101'), block('tool.output', { conflict: { code: 'stale_version', version: 'mv1:abc' }, findings: [], duration_f: 90 })]),
    row('video_motion_write', [input('cp_102'), block('tool.output', { findings: [{ level: 'error', message: 'bad' }], duration_f: 90 })]),
    row('video_motion_write', [input('cp_103'), block('tool.output', { isError: true, content: [{ type: 'text', text: JSON.stringify(written) }] })]),
    row('video_motion_write', [input('cp_104'), block('tool.output', { clip: { type: 'motion' }, version: 'mv1:abc' })]),
    row('video_motion_write', [input('cp_105'), block('tool.output', { clip: 'clip_1', version: 'v1' })]),
    row('video_motion_write', [input('cp_106'), block('tool.output', { clip: { id: 'clip_1' } })]),
    row('video_motion_write', [input('not-a-project'), block('tool.output', written)]),
    row('video_motion_write', [block('tool.output', written)]),
    row('video_motion_write', [input('cp_107'), block('tool.output', written)], 'failed'),
    foreign,
  ];
  expect(turnEditorResources({ kind: 'turn', id: 'turn_1', rows })).toEqual({ editors: [], motionIds: [] });
});
