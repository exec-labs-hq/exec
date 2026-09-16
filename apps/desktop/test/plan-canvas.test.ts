/**
 * The Plan Canvas invariants that are expensive to get wrong.
 *
 * Three things are covered here and nothing else, because the rest of the
 * canvas is visual and is better judged by looking at it:
 *
 *   1. The structured edit protocol refuses a stale edit. This is the guard
 *      that stops an agent overwriting bytes a person typed while it was
 *      thinking, and a guard that silently passes is worse than no guard.
 *   2. The durable `exec:task` marker survives in the document. It is hidden
 *      from the reader, and hiding is one small step away from deleting; if it
 *      is ever deleted, the checklist silently orphans its sub-plans.
 *   3. The editor declares itself dark and reserves no gutter. This is the
 *      defect that painted a near-white bar down the side of every plan.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import type { Extension } from '@codemirror/state';

const browser = new Window();
// `navigator` is a getter-only global in Node, so it is left alone: CodeMirror
// reads it for platform detection and Node's own value is a fine answer.
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: ReturnType<typeof browser.setTimeout>) => browser.clearTimeout(handle),
  MutationObserver: browser.MutationObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
});

const { EditorState } = await import('@codemirror/state');
const { EditorView } = await import('@codemirror/view');
const { history, undo } = await import('@codemirror/commands');
const { markdown, markdownLanguage } = await import('@codemirror/lang-markdown');
const { GFM } = await import('@lezer/markdown');
const { deriveStructure } = await import('../ui/features/workspace/documents/canvas/structure/model.js');
const { applyPlanEdits } = await import('../ui/features/workspace/documents/canvas/protocol/edits.js');
const {
  harnessChecklistAnnotations,
  protectHarnessChecklist,
} = await import('../ui/features/workspace/documents/canvas/checklist-guard.js');
const { parseChecklist } = await import('../ui/features/plans/editor/model/plan-facts.js');

const finalCanvasSource = (name: string): string =>
  readFileSync(new URL(`../ui/features/workspace/documents/canvas/${name}`, import.meta.url), 'utf8');

const finalSource = (path: string): string =>
  readFileSync(new URL(`../ui/features/${path}`, import.meta.url), 'utf8');

function mount(doc: string, extensions: Extension[] = []): InstanceType<typeof EditorView> {
  const host = browser.document.createElement('div');
  browser.document.body.append(host);
  return new EditorView({
    parent: host as unknown as HTMLElement,
    state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage, extensions: [GFM] }), ...extensions],
    }),
  });
}

const PLAN = [
  '# Durable transcript recovery',
  '',
  '## Model',
  '',
  'Claim identity at wire admission.',
  '',
  '## Verification',
  '',
  '- [x] Address space <!-- exec:task=t1 -->',
  '- [ ] Hash guard <!-- exec:task=t2 -->',
  '',
].join('\n');

test('a block address resolves to the bytes an agent was shown', () => {
  const view = mount(PLAN);
  const structure = deriveStructure(view.state);

  // Sections number independently at each level, and a block is addressed
  // within the section that contains it.
  assert.deepEqual(
    structure.headings.map((heading) => `${heading.address}:${heading.text}`),
    ['s1:Durable transcript recovery', 's1/s1:Model', 's1/s2:Verification'],
  );

  const paragraph = structure.blocks.find((block) => block.address === 's1/s1/p1');
  assert.ok(paragraph, 'the paragraph under Model is addressable');
  assert.equal(view.state.doc.sliceString(paragraph.from, paragraph.to), 'Claim identity at wire admission.');
  view.destroy();
});

test('a structured edit applies as one atomic transaction', () => {
  const view = mount(PLAN);
  const before = deriveStructure(view.state);
  const target = before.blocks.find((block) => block.address === 's1/s1/p1')!;

  const result = applyPlanEdits(view, [
    { op: 'replaceBlock', address: target.address, hash: target.hash, text: 'Claim identity at admission, before dispatch.' },
  ]);

  assert.equal(result.ok, true);
  assert.match(view.state.doc.toString(), /before dispatch\./);
  // Everything outside the named block is byte-identical. A whole-document
  // rewrite is exactly what this protocol exists to avoid.
  assert.match(view.state.doc.toString(), /^# Durable transcript recovery\n\n## Model\n/);
  assert.match(view.state.doc.toString(), /- \[x\] Address space <!-- exec:task=t1 -->/);
  view.destroy();
});

test('an edit whose block changed underneath it is refused, and nothing is written', () => {
  const view = mount(PLAN);
  const target = deriveStructure(view.state).blocks.find((block) => block.address === 's1/s1/p1')!;
  const staleHash = target.hash;

  // The person edits the same paragraph while the agent is drafting.
  view.dispatch({ changes: { from: target.to, to: target.to, insert: ' Then persist it.' } });
  const afterPersonEdit = view.state.doc.toString();

  const result = applyPlanEdits(view, [
    { op: 'replaceBlock', address: target.address, hash: staleHash, text: 'Something else entirely.' },
  ]);

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.refusal.reason, 'stale');
  assert.equal(view.state.doc.toString(), afterPersonEdit, 'a refused edit must not write a single byte');
  view.destroy();
});

test('the checklist guard preserves unrelated prose while refusing a human task edit', () => {
  let blocked = 0;
  const view = mount(PLAN, [protectHarnessChecklist(() => { blocked += 1; })]);
  const proseAt = PLAN.indexOf('Claim identity');
  const taskAt = PLAN.indexOf('Hash guard');

  view.dispatch({
    changes: [
      { from: proseAt, to: proseAt, insert: 'Always ' },
      { from: taskAt, to: taskAt + 'Hash'.length, insert: 'Changed' },
    ],
  });

  assert.match(view.state.doc.toString(), /Always Claim identity at wire admission\./);
  assert.match(view.state.doc.toString(), /- \[ \] Hash guard <!-- exec:task=t2 -->/);
  assert.equal(blocked, 1);
  view.destroy();
});

test('the checklist guard keeps annotated harness writes out of human undo history', () => {
  const view = mount(PLAN, [history(), protectHarnessChecklist()]);
  const taskAt = PLAN.indexOf('Hash guard');

  view.dispatch({
    changes: { from: taskAt, to: taskAt + 'Hash'.length, insert: 'Durable hash' },
    annotations: harnessChecklistAnnotations,
  });
  assert.match(view.state.doc.toString(), /Durable hash guard/);
  assert.equal(undo(view), false);
  assert.match(view.state.doc.toString(), /Durable hash guard/);
  view.destroy();
});

test('a refusal is all-or-nothing across the whole set of edits', () => {
  const view = mount(PLAN);
  const structure = deriveStructure(view.state);
  const good = structure.blocks.find((block) => block.address === 's1/s1/p1')!;
  const original = view.state.doc.toString();

  // The first edit is valid. The second names a block that does not exist.
  const result = applyPlanEdits(view, [
    { op: 'replaceBlock', address: good.address, hash: good.hash, text: 'Rewritten.' },
    { op: 'replaceBlock', address: 's9/p9', hash: good.hash, text: 'Nowhere.' },
  ]);

  assert.equal(result.ok, false);
  assert.equal(
    view.state.doc.toString(),
    original,
    'a partially applied set would leave a document nobody authored',
  );
  view.destroy();
});

test('the durable exec:task marker is concealed in the view and kept in the bytes', () => {
  // The marker is written by the engine and parsed by `plan-identity.ts`.
  // Removing it orphans a sub-plan, so concealment must never become deletion.
  const conceal = finalCanvasSource('decorations/concealMarkers.ts');
  assert.match(conceal, /Decoration\.replace\(\{\}\)/, 'the marker is replaced in the view, not edited out');
  assert.ok(!/dispatch|changes:/.test(conceal), 'nothing in the conceal path may write to the document');
  assert.match(conceal, /atomicRanges/, 'a hidden range must be skipped by the caret, not walked through');

  // The checklist still reads the marker, so the two stay in agreement.
  const checklist = parseChecklist(PLAN);
  assert.equal(checklist.items.length, 2);
  assert.equal(checklist.done, 1);
  assert.deepEqual(checklist.items.map((item) => item.id), ['t1', 't2']);
  assert.deepEqual(checklist.items.map((item) => item.title), ['Address space', 'Hash guard']);
});

test('the canvas declares its appearance and reserves no gutter', () => {
  const theme = finalCanvasSource('theme/theme.ts');
  const chrome = [
    finalCanvasSource('theme/chrome-layout.ts'),
    finalCanvasSource('theme/chrome-blocks.ts'),
  ].join('\n');
  // Without the `dark` flag CodeMirror layers its light base theme underneath,
  // whose `.cm-gutters` and `.cm-panels` paint near-white chrome that no amount
  // of token styling on top can reach.
  assert.match(theme, /EditorView\.theme\(canvasChrome, \{ dark: true \}\)/);
  assert.match(theme, /EditorView\.theme\(canvasChrome, \{ dark: false \}\)/);
  assert.match(theme, /export function canvasTheme\(dark: boolean\)/,
    'appearance must be a parameter, so it can track the live theme');

  // An empty gutter still renders the gutter's chrome. It was the visible half
  // of the same defect.
  const hook = finalCanvasSource('useCanvas.ts');
  assert.ok(!hook.includes('lineNumbers'), 'a plan document has no line numbers and needs no gutter');
  assert.ok(!/'[^']*\.cm-gutter/.test(chrome), 'no gutter is styled because none is mounted');
});

test('the shared Canvas runtime preserves the CodeMirror lifecycle', () => {
  const refs = finalCanvasSource('model/refs.ts');
  const runtime = finalCanvasSource('hooks/useCanvasRuntime.ts');
  const structure = finalCanvasSource('hooks/useCanvasStructure.ts');
  const extensions = finalCanvasSource('runtime/editor-extensions.ts');
  const api = finalCanvasSource('runtime/createCanvasApi.ts');
  const markdownPreview = readFileSync(
    new URL('../ui/features/workspace/documents/markdown/MarkdownPreview.tsx', import.meta.url),
    'utf8',
  );

  assert.match(refs, /onChangeRef\.current = options\.onChange/);
  assert.match(refs, /onSaveRequestRef\.current = options\.onSaveRequest/);
  assert.match(runtime, /new EditorView/);
  assert.match(runtime, /presentationRef\.current\.reconfigure/);
  assert.match(runtime, /editabilityRef\.current\.reconfigure/);
  assert.match(runtime, /STRUCTURE_DEBOUNCE_MS = 200/);
  assert.match(runtime, /annotations: harnessChecklistAnnotations/);
  assert.match(runtime, /viewRef\.current\?\.destroy\(\)/);
  assert.match(extensions, /protectHarnessChecklist/);
  assert.match(extensions, /Mod-s/);
  assert.match(extensions, /display === 'source'/);
  assert.match(structure, /window\.requestAnimationFrame/);
  assert.match(structure, /scrollParentOf/);
  assert.match(api, /applyPlanEdits/);
  assert.match(api, /setAppendHighlight\.of/);
  assert.match(api, /prefers-reduced-motion: reduce/);
  assert.match(markdownPreview, /\.\.\/canvas\/public\.js/);
  assert.ok(!markdownPreview.includes('console/editor/canvas'));
});

test('the final Canvas owns its structure, edit, decoration, and block runtime leaves', () => {
  const finalLeaves = [
    'structure/hash.ts',
    'structure/model.ts',
    'protocol/edits.ts',
    'checklist-guard.ts',
    'markdown-ops.ts',
    'decorations/appendHighlight.ts',
    'decorations/blockLayout.ts',
    'decorations/concealMarkers.ts',
    'decorations/taskList.ts',
    'decorations/table.ts',
    'blocks/blockWidgets.ts',
    'blocks/mermaid.ts',
    'blocks/registry.ts',
    'blocks/renderQueue.ts',
    'blocks/sanitize.ts',
  ];

  for (const path of finalLeaves) {
    assert.doesNotMatch(finalCanvasSource(path), /console\/editor\/canvas/);
  }
});

test('final Markdown and Plan editor consumers use the narrow Canvas public port', () => {
  const consumers = [
    'workspace/documents/markdown/model/markdown.ts',
    'workspace/documents/markdown/components/MarkdownRenderer.tsx',
    'plans/editor/hooks/usePlanAgent.ts',
    'plans/editor/hooks/usePlanEditorController.ts',
    'plans/editor/hooks/usePlanAgentProposal.ts',
  ];

  for (const path of consumers) {
    const content = finalSource(path);
    assert.match(content, /workspace\/documents\/canvas\/public\.js|\.\.\/\.\.\/canvas\/public\.js/);
    assert.doesNotMatch(content, /console\/editor\/canvas/);
  }
});

test('no raw visual literal reaches the canvas theme', () => {
  const theme = [
    finalCanvasSource('theme/chrome-layout.ts'),
    finalCanvasSource('theme/chrome-blocks.ts'),
    finalCanvasSource('theme/highlight.ts'),
  ].join('\n');
  const literals = theme.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g);
  assert.equal(literals, null, `theme must resolve every value from tokens, found ${literals?.join(', ')}`);
});

test('the final Canvas theme owns its token map', () => {
  const publicPort = finalCanvasSource('theme/public.ts');
  const runtime = finalCanvasSource('runtime/editor-extensions.ts');
  const chrome = finalCanvasSource('theme/chrome.ts');
  const metricSource = finalCanvasSource('theme/metrics.ts');

  assert.match(publicPort, /BLOCK_LANE_WIDTH/);
  assert.match(publicPort, /PROSE_WIDTH/);
  assert.match(publicPort, /canvasTheme/);
  assert.match(runtime, /from '\.\.\/theme\/public\.js'/);
  assert.doesNotMatch(runtime, /console\/editor\/canvas\/theme/);
  assert.match(chrome, /\.\.\.canvasLayoutChrome,[\s\S]*?\.\.\.canvasBlockChrome/);
  assert.match(metricSource, /export const PROSE_WIDTH = 680;/);
  assert.match(metricSource, /export const BLOCK_LANE_WIDTH = 960;/);
});
