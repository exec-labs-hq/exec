import { expect, test } from 'vitest';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { presentToolBlock, presentToolSection, toolIoSections } from '../tool-presentation.js';

const block = (semanticType: string, ordinal = 0): HarnessContentBlock => ({
  id: `${semanticType}-${ordinal}`, blockKey: semanticType, ordinal, contentModelVersion: 1,
  semanticType, relation: null, label: 'Vendor label', mediaType: 'application/json', revision: 1,
  storage: { kind: 'inline_json', value: { path: 'src/main.ts' } }, metadata: null,
  complete: true, contentSha256: null, byteCount: null,
});

test.each([
  ['Claude Code', ['tool.input', 'tool.output']],
  ['Pi', ['tool.input', 'tool.output']],
  ['Codex MCP', ['tool.input', 'tool.identity', 'tool.output', 'tool.details']],
  ['Codex command', ['tool.input.command', 'tool.output', 'tool.exit']],
  ['OpenCode', ['tool.input', 'tool.output', 'tool.error', 'tool.metadata', 'tool.attachments']],
  ['ACP agents', ['tool.input', 'tool.output', 'tool.output.text', 'file.change', 'tool.terminal', 'tool.locations']],
] as const)('%s content uses the same two sections', (_agent, semantics) => {
  const sections = toolIoSections(semantics.map((semantic, ordinal) => block(semantic, ordinal)));
  expect(sections.map((section) => section.title)).toEqual(['Input', 'Output']);
  expect(sections.flatMap((section) => section.blocks).map((entry) => entry.semanticType))
    .toEqual(semantics.filter((semantic) => !['tool.identity', 'tool.exit', 'tool.metadata', 'tool.locations'].includes(semantic)));
});

test('output-only changes, attachments and unknown vendor results are retained in ordinal order', () => {
  const blocks = [block('vendor.future', 3), block('file.changes', 1), block('tool.attachments', 2), block('assistant.text', 4)];
  const sections = toolIoSections(blocks);
  expect(sections.map((section) => section.title)).toEqual(['Output']);
  expect(sections[0]?.blocks.map((entry) => entry.ordinal)).toEqual([1, 2, 3, 4]);
  expect(blocks.map((entry) => entry.ordinal)).toEqual([3, 1, 2, 4]);
  expect(toolIoSections([block('tool.identity'), block('tool.exit')])).toEqual([]);
});

test('query and relation-based arguments belong to Input without depending on vendor labels', () => {
  const sections = toolIoSections([block('web.search.query'), { ...block('vendor.args', 1), relation: 'input' }]);
  expect(sections.map((section) => section.title)).toEqual(['Input']);
  expect(sections[0]?.blocks).toHaveLength(2);
});

test('JSON input and returned objects preserve envelope-named fields and result siblings', () => {
  const value = { text: 'needle', content: [{ text: 'returned text' }], output: 'a value', path: 'src/main.ts' };
  for (const semantic of ['tool.input', 'tool.output']) {
    const presented = presentToolBlock({ ...block(semantic), storage: { kind: 'inline_json', value } });
    expect(JSON.parse(presented.body ?? '')).toEqual(value);
    expect(presented.title).toBe(semantic === 'tool.input' ? 'Input' : 'Output');
  }
  expect(presentToolBlock({ ...block('tool.output'), storage: { kind: 'inline_json', value: null } }).body).toBe('null');
});

test('failed output retains both partial success and errors, while artifact identity stays inspectable', () => {
  const value = { stdout: 'First file read', error: 'Second file missing' };
  const presented = presentToolBlock({ ...block('tool.output'), storage: { kind: 'inline_json', value } }, true);
  expect(JSON.parse(presented.body ?? '')).toEqual(value);
  expect(presented.lines.every((line) => line.tone === 'danger')).toBe(true);
  const artifact = { ...block('tool.output'), storage: { kind: 'artifact' as const, artifactId: 'result-1' } };
  expect(toolIoSections([artifact])[0]?.blocks[0]).toBe(artifact);
  expect(presentToolBlock(artifact)).toMatchObject({ title: 'Output', body: null, artifactId: 'result-1' });
});

test.each(['tool.input', 'tool.output'])('%s previews five lines and keeps all eleven lines for the tab', (semantic) => {
  const text = Array.from({ length: 11 }, (_, index) => `line ${index + 1}`).join('\n');
  const presented = presentToolBlock({ ...block(semantic), storage: { kind: 'inline_text', text } });
  expect(presented.lines).toHaveLength(5);
  expect(presented.totalLines).toBe(11);
  expect(presented.truncated).toBe(true);
  expect(presented.body).toBe(text);
});

test('a large single-line result is bounded even when it has no newline', () => {
  const text = JSON.stringify({ content: [{ type: 'text', text: 'x'.repeat(20_000) }] });
  const presented = presentToolBlock({ ...block('tool.output'), storage: { kind: 'inline_text', text } });
  expect(presented.lines[0]?.text.length).toBeLessThanOrEqual(241);
  expect(presented.truncated).toBe(true);
  expect(presented.body).toBe(text);
});

test('shortening a preview never leaves half of an emoji at the boundary', () => {
  const text = 'x'.repeat(239) + '😀' + 'y'.repeat(300);
  const presented = presentToolBlock({ ...block('tool.output'), storage: { kind: 'inline_text', text } });
  expect(presented.lines[0]?.text).toBe('x'.repeat(239) + '…');
  expect(presented.body).toBe(text);
});

test('multiple returned blocks share one five-line preview and one complete document', () => {
  const blocks = [0, 1, 2].map((ordinal) => ({ ...block('tool.output.text', ordinal),
    storage: { kind: 'inline_text' as const, text: 'one\ntwo\nthree\nfour\nfive' } }));
  const document = presentToolSection({ title: 'Output', blocks });
  expect(document.presented.lines).toHaveLength(5);
  expect(document.presented.truncated).toBe(true);
  expect(document.presented.body).toBe(blocks.map((entry) => entry.storage.text).join('\n\n'));
});

test.each([false, true])('a stored full result and preview produce one source regardless of order (%s)', (fullFirst) => {
  const preview = { ...block('tool.output.preview'), id: 'preview', blockKey: 'output',
    storage: { kind: 'inline_text' as const, text: 'head\n\n[0 bytes omitted. Full output: file]\n\ntail' } };
  const full = { ...block('tool.output', 1), id: 'full', blockKey: 'output.full',
    storage: { kind: 'artifact' as const, artifactId: 'saved-result' } };
  const document = presentToolSection({ title: 'Output', blocks: fullFirst ? [full, preview] : [preview, full] });
  expect(document.parts).toBeUndefined();
  expect(document.presented.artifactId).toBe('saved-result');
  expect(document.presented.lines.map((line) => line.text)).toEqual(['head']);
});

test('execution details disappear while unknown returned detail fields stay available', () => {
  const details = { ...block('tool.details'), storage: { kind: 'inline_json' as const,
    value: { durationMs: 178, readOnlyHint: true } } };
  expect(toolIoSections([details])).toEqual([]);
  const sections = toolIoSections([{ ...details, storage: { kind: 'inline_json',
    value: { ...details.storage.value, vendorResult: 'keep me' } } }]);
  expect(presentToolSection(sections[0]!).presented.body).toBe('{\n  "vendorResult": "keep me"\n}');
});

test('raw JSON text preserves numeric precision and shares line counts across preview, copy and tab', () => {
  const text = '{"id":9007199254740993,"value":1e+20}';
  const document = presentToolSection({ title: 'Output', blocks: [{ ...block('tool.output'),
    storage: { kind: 'inline_text', text } }] });
  expect(document.presented.body).toBe(text);
  expect(document.presented.totalLines).toBe(document.presented.body!.split('\n').length);
});

test('artifact prefixes preserve the same raw lines as the bounded full viewer', () => {
  const text = JSON.stringify({ content: [{ type: 'text', text: 'Saved output' }] });
  const document = presentToolSection({ title: 'Output', blocks: [{ ...block('tool.output'),
    storage: { kind: 'artifact', artifactId: 'saved' } }] }, false, new Map([['saved', text]]));
  expect(document.presented.lines.map((line) => line.text)).toEqual([text]);
});

test('an unresolved artifact never lets a later result jump ahead in the preview', () => {
  const artifact = { ...block('tool.output'), storage: { kind: 'artifact' as const, artifactId: 'first' } };
  const later = { ...block('tool.output.text', 1), storage: { kind: 'inline_text' as const, text: 'later' } };
  const section = { title: 'Output' as const, blocks: [artifact, later] };
  expect(presentToolSection(section).presented.lines.every((line) => line.text === '')).toBe(true);
  expect(presentToolSection(section, false, new Map([['first', 'earlier']])).presented.lines.map((line) => line.text))
    .toEqual(['earlier', '', 'later']);
});
